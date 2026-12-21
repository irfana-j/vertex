// A three-node "vertex" mark — every tracked template is literally a graph
// of nodes, so this is the product's own concept rather than an arbitrary
// mark. Reused wherever the brand square appears (sidebar, login page);
// color comes from the parent via currentColor.
export default function BrandMark({ className }: { className?: string }) {
  return (
    <span className={className}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 6L6.5 16M12 6l5.5 10M7 17h10" />
        <circle cx="12" cy="5.4" r="2.1" fill="currentColor" stroke="none" />
        <circle cx="6" cy="17.2" r="2.1" fill="currentColor" stroke="none" />
        <circle cx="18" cy="17.2" r="2.1" fill="currentColor" stroke="none" />
      </svg>
    </span>
  )
}
