'use client';

import {
    DefaultLoading,
    DefaultError,
    GroupsList,
    Button,
    Dialog,
    DialogContent,
    DialogBody,
} from '@maany_shr/e-class-ui-kit';
import type { GroupOverviewCardDetails } from '@maany_shr/e-class-ui-kit';
import { useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { TLocale } from '@maany_shr/e-class-translations';
import { viewModels } from '@maany_shr/e-class-models';
import { useState, useMemo, useCallback, useEffect } from 'react';
import { trpc } from '../../../trpc/cms-client';
import { useListCourseGroupsPresenter } from '../../../hooks/use-list-course-groups-presenter';
import { useRegisterCoachToGroupPresenter } from '../../../hooks/use-register-coach-to-group-presenter';
import useClientSidePagination from '../../../utils/use-client-side-pagination';
import { useTranslations } from 'next-intl';
import { isCourseGroupManagerRole } from '../../../../common/utils/course-group-access';
import GroupNoteTemplateEditor from './group-note-template-editor';


interface EnrolledCourseGroupsProps {
    courseSlug: string;
    courseId: number;
    currentRole: string;
}

// Backend data structure from the API
interface BackendGroup {
    id: number;
    name: string;
    actualStudentCount: number;
    maxStudentCount?: number | null;
    course: {
        id: number;
        title: string;
        slug: string;
        imageUrl: string;
    };
    coaches: Array<{
        id: number;
        username: string;
        name: string;
        surname: string;
        avatarUrl: string;
        isCurrentUser: boolean;
    }>;
    source:
        | { type: 'course' }
        | { type: 'package'; packageId: number; packageTitle: string };
}

export default function CoachCourseGroups({
    courseSlug,
    courseId,
    currentRole,
}: EnrolledCourseGroupsProps) {
    const locale = useLocale() as TLocale;
    const router = useRouter();

    // Add translations
    const t = useTranslations('pages.course.groups');

    // Superadmin / admin / course creator: manage without coupon membership
    const canManageAllGroups = isCourseGroupManagerRole(currentRole);

    const [groupsResponse] = trpc.listCourseGroups.useSuspenseQuery({
        courseSlug,
    });

    const [groupsViewModel, setGroupsViewModel] = useState<
        viewModels.TListCourseGroupsViewModel | undefined
    >(undefined);

    const { presenter } = useListCourseGroupsPresenter(setGroupsViewModel);

    const utils = trpc.useUtils();

    // Group note template is editable only by admins and the creator of this course
    // (currentRole is derived from getCourseAccess; superadmin is normalised to 'admin')
    const canEditGroupNoteTemplate =
        currentRole === 'admin' || currentRole === 'course_creator';

    // State for coupon code handling
    const [couponCode, setCouponCode] = useState<string>('');

    // State for cross-course success dialog
    const [crossCourseInfo, setCrossCourseInfo] = useState<{
        groupName: string;
        courseTitle: string;
        courseSlug: string;
    } | null>(null);

    // View model state for register mutation result
    const [registerViewModel, setRegisterViewModel] = useState<
        viewModels.TRegisterCoachToGroupViewModel | undefined
    >(undefined);

    // Presenter for transforming mutation results
    const { presenter: registerPresenter } = useRegisterCoachToGroupPresenter(setRegisterViewModel);

    const registerCoachMutation = trpc.registerCoachToGroup.useMutation();

    // Derive feedback from view model
    const feedbackMessage = useMemo(() => {
        if (!registerViewModel) return undefined;
        if (registerViewModel.mode === 'default') {
            return { type: 'success' as const, message: t('couponSuccess') };
        }
        if (registerViewModel.mode === 'kaboom' || registerViewModel.mode === 'not-found') {
            return { type: 'error' as const, message: t('couponError') };
        }
        return undefined;
    }, [registerViewModel, t]);

    // Auto-dismiss feedback after 10 seconds
    useEffect(() => {
        if (registerViewModel) {
            const timer = setTimeout(() => {
                setRegisterViewModel(undefined);
            }, 10000);
            return () => clearTimeout(timer);
        }
    }, [registerViewModel]);

    // State for load more loading
    const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);

    // Transform backend groups data to UI format
    const transformedGroups: GroupOverviewCardDetails[] = useMemo(() => {
        // Access groups from the TRPC response structure - using type assertion due to mock typing
        const responseData = groupsResponse as any;
        const groups = responseData?.data?.groups || [];

        if (!Array.isArray(groups)) return [];

        return (groups as BackendGroup[]).map((group: BackendGroup): GroupOverviewCardDetails => {
            return {
                groupId: group.id,
                groupName: group.name,
                currentStudents: group.actualStudentCount,
                totalStudents: group.maxStudentCount ?? undefined,
                course: {
                    image: group.course.imageUrl || '',
                    title: group.course.title,
                    slug: group.course.slug,
                },
                coaches: group.coaches?.map(coach => ({
                    name: `${coach.name} ${coach.surname}`,
                    isCurrentUser: coach.isCurrentUser,
                    avatarUrl: coach.avatarUrl || undefined,
                })) || [],
                source: group.source.type === 'package'
                    ? { type: 'package', packageTitle: group.source.packageTitle }
                    : { type: 'course' },
            };
        });
    }, [groupsResponse, t]);

    // Use client-side pagination for groups
    const {
        displayedItems: displayedGroups,
        hasMoreItems,
        handleLoadMore: originalHandleLoadMore,
    } = useClientSidePagination({
        items: transformedGroups,
        itemsPerPage: 6, // Show 6 groups initially
        itemsPerPage2xl: 9, // Show 9 groups on 2xl screens
    });

    // Enhanced load more handler with loading state
    const handleLoadMore = useCallback(() => {
        setIsLoadingMore(true);
        originalHandleLoadMore();
        setIsLoadingMore(false);
    }, [originalHandleLoadMore]);

    // Handle coupon code changes
    const handleCouponCodeChange = useCallback((value: string) => {
        setCouponCode(value);
        // Clear feedback when user starts typing
        if (registerViewModel) {
            setRegisterViewModel(undefined);
        }
    }, [registerViewModel]);

    // Handle coupon code validation and registration
    const handleValidateCode = useCallback(async () => {
        if (!couponCode.trim()) return;

        // Reset view model before operation
        setRegisterViewModel(undefined);

        const result = await registerCoachMutation.mutateAsync({
            couponCode: couponCode.trim(),
            // A package group belongs to every course of its package: stay on this course when it is one of them
            courseSlug,
        });

        // Pass through presenter to update view model
        // @ts-ignore
        await registerPresenter.present(result, registerViewModel);

        if (result.success) {
            setCouponCode('');
            const group = (result as any).data?.group;
            if (group && group.course.slug !== courseSlug) {
                // Group belongs to a different course — show cross-course dialog
                setCrossCourseInfo({
                    groupName: group.name,
                    courseTitle: group.course.title,
                    courseSlug: group.course.slug,
                });
                // Clear the inline feedback since we show a dialog instead
                setRegisterViewModel(undefined);
            } else {
                utils.listCourseGroups.invalidate({ courseSlug });
            }
        }
    }, [couponCode, registerCoachMutation, registerPresenter, registerViewModel, utils, courseSlug]);

    // Handle course navigation
    const handleClickCourse = useCallback((slug: string) => {
        router.push(`/${locale}/courses/${slug}`);
    }, [router, locale]);

    // Handle group management
    const handleManageGroup = useCallback((groupId: string) => {
        router.push(`/${locale}/workspace/courses/${courseSlug}/groups/${groupId}`);
    }, [router, locale, courseSlug]);



    if (!groupsResponse) {
        return <DefaultLoading locale={locale} variant="minimal" />;
    }

    const responseData = groupsResponse as any;
    if (!responseData.success || !responseData.data) {
        return (
            <DefaultError
                type="simple"
                locale={locale}
                title={t('error.title')}
                description={t('error.description')}
            />
        );
    }

    return (
        <div className="space-y-6">
            {/* Cross-course success dialog */}
            <Dialog
                open={crossCourseInfo !== null}
                onOpenChange={(open) => {
                    if (!open) setCrossCourseInfo(null);
                }}
                defaultOpen={false}
            >
                <DialogContent showCloseButton closeOnOverlayClick closeOnEscape>
                    <DialogBody>
                        <div className="flex flex-col items-center gap-4 text-center">
                            <p className="text-base text-text-primary">
                                {crossCourseInfo && t('crossCourseSuccess', {
                                    groupName: crossCourseInfo.groupName,
                                    courseTitle: crossCourseInfo.courseTitle,
                                })}
                            </p>
                            <Button
                                variant="primary"
                                size="medium"
                                text={t('goToCourse')}
                                onClick={() => {
                                    if (crossCourseInfo) {
                                        router.push(`/${locale}/courses/${crossCourseInfo.courseSlug}?tab=groups`);
                                        setCrossCourseInfo(null);
                                    }
                                }}
                            />
                        </div>
                    </DialogBody>
                </DialogContent>
            </Dialog>

            {canEditGroupNoteTemplate && (
                <GroupNoteTemplateEditor
                    locale={locale}
                    courseSlug={courseSlug}
                    courseId={courseId}
                />
            )}

            <GroupsList
                locale={locale}
                allGroups={displayedGroups}
                couponCode={couponCode}
                onCouponCodeChange={handleCouponCodeChange}
                onValidateCode={handleValidateCode}
                onClickCourse={handleClickCourse}
                onClickManage={handleManageGroup}
                isValidating={registerCoachMutation.isPending}
                hasValidationMessage={!!feedbackMessage}
                validationMessage={feedbackMessage?.message}
                validationMessageType={feedbackMessage?.type}
                isLoading={registerCoachMutation.isPending}
                showGroupToggle={currentRole !== 'coach'}
                canManageAllGroups={canManageAllGroups}
                showJoinGroup={!canManageAllGroups}
            />

            {/* Load More Button */}
            {hasMoreItems && (
                <div className="flex justify-center mt-8">
                    <Button
                        variant="text"
                        size="medium"
                        onClick={handleLoadMore}
                        text={isLoadingMore ? t('loading') : t('loadMoreButton')}
                        disabled={isLoadingMore}
                    />
                </div>
            )}
        </div>
    );
}
