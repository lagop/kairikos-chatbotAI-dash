import { SkeletonList } from '@/components/portal/Skeleton';

export default function PortalLoading() {
  return <SkeletonList count={3} height={120} />;
}
