import { lazy, Suspense } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";

// The form (with its phone input and validation, ~35KB) downloads only when the dialog opens: the dashboard banner
// that offers it is shown to every inactive mentor, most of whom never reopen their application.
const MentorApplicationForm = lazy(() => import("@/components/MentorApplicationForm"));

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

const MentorApplicationDialog = ({ open, onOpenChange }: Props) => {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto p-0">
        <Suspense fallback={<div className="flex h-64 items-center justify-center"><div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" /></div>}>
          <MentorApplicationForm onComplete={() => onOpenChange(false)} />
        </Suspense>
      </DialogContent>
    </Dialog>
  );
};

export default MentorApplicationDialog;
