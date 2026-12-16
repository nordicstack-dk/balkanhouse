import { ProductGridSkeleton } from '@/components/ui/Skeleton'

// Only for /shop itself (route group): a loading boundary above the category
// page would stream a 200 before its notFound() (audit item 32 follow-up).
// Rendered inside the shop layout, so the search bar, category nav and
// heading stay in place — only the product cards show placeholders.
export default function Loading() {
  return (
    <div aria-busy="true">
      <ProductGridSkeleton count={8} />
    </div>
  )
}
