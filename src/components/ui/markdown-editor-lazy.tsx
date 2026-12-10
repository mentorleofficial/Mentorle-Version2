import { lazy, Suspense, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

// The rich-text editor (tiptap + prosemirror, ~400KB) loads only when a form that uses it is shown, not with the
// page around it. Same props as MarkdownEditor; a box of the same height holds its place meanwhile.
const Editor = lazy(() => import("@/components/ui/markdown-editor").then((m) => ({ default: m.MarkdownEditor })));

type Props = ComponentProps<typeof Editor>;

export function MarkdownEditor(props: Props) {
  const minHeight = `${Math.max((props.rows ?? 12) * 1.6, 12)}rem`;
  return (
    <Suspense
      fallback={<div className={cn("rounded-md border border-input bg-background animate-pulse", props.className)} style={{ minHeight }} aria-busy="true" />}
    >
      <Editor {...props} />
    </Suspense>
  );
}
