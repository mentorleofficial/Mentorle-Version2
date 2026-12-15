import { MapPin, School } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { initials } from "./api";

// The details that tell two mentees with the same name apart: partly hidden email, college, location, headline
// and when they joined. Never the full email or phone number.
export default function MenteeIdentity({ name, avatar, emailHint, college, location, extra }: {
  name: string | null; avatar: string | null; emailHint: string | null; college: string | null; location: string | null; extra?: string | null;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3">
      <Avatar className="h-9 w-9 shrink-0">
        {avatar && <AvatarImage src={avatar} alt="" />}
        <AvatarFallback className="text-xs">{initials(name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{name || "Unnamed mentee"}</p>
        {emailHint && <p className="truncate text-xs text-muted-foreground">{emailHint}</p>}
        {(college || location) && (
          <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {college && <span className="inline-flex min-w-0 items-center gap-1"><School className="h-3 w-3 shrink-0" /><span className="truncate">{college}</span></span>}
            {location && <span className="inline-flex min-w-0 items-center gap-1"><MapPin className="h-3 w-3 shrink-0" /><span className="truncate">{location}</span></span>}
          </p>
        )}
        {extra && <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{extra}</p>}
      </div>
    </div>
  );
}

