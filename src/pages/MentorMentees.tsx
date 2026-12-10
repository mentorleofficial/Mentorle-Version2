import { useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import AppLayout from "@/components/AppLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMentorMentees } from "@/features/mentor-mentees/useMentorMentees";
import { MenteeDetailsDialog } from "@/features/mentor-mentees/components/MenteeDetailsDialog";
import { Search, Users } from "lucide-react";

const initials = (name: string) =>
  name.split(" ").map((p) => p[0]).join("").slice(0, 2).toUpperCase();

const MentorMentees = () => {
  const { user } = useAuth();
  const { data: rows = [], isLoading } = useMentorMentees(user?.id);

  const [selectedMenteeId, setSelectedMenteeId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const filteredRows = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return rows;
    return rows.filter((r) => r.mentee.full_name?.toLowerCase().includes(q) || r.mentee.email?.toLowerCase().includes(q));
  }, [rows, searchQuery]);

  const totalMentees = filteredRows.length;

  return (
    <AppLayout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center">
                <Users className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h1 className="text-2xl font-bold tracking-tight">My Mentees</h1>
                <p className="text-muted-foreground mt-1">
                  Manage and connect with all your mentees
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            {/* Search */}
            <div className="relative w-full sm:w-80">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search mentees..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10"
              />
            </div>

          </div>
        </div>

        {/* Stats */}
        {!isLoading && totalMentees > 0 && (
          <div className="text-sm text-muted-foreground">
            Showing {totalMentees} mentee{totalMentees !== 1 ? "s" : ""}
          </div>
        )}

        {/* Content */}
        {isLoading ? (
          <Card>
            <CardContent className="py-12 text-center text-muted-foreground">
              Loading your mentees...
            </CardContent>
          </Card>
        ) : filteredRows.length === 0 ? (
          <Card>
            <CardContent className="py-16 text-center">
              <Users className="mx-auto h-12 w-12 text-muted-foreground/50 mb-4" />
              <h3 className="text-lg font-medium">No mentees found</h3>
              <p className="text-muted-foreground mt-2">
                {searchQuery
                  ? "No matches for your search."
                  : "You don't have any mentees yet. They'll appear here once a mentee books a session with you."}
              </p>
            </CardContent>
          </Card>
        ) : (
          <Card className="overflow-hidden">
            <CardHeader className="pb-4 border-b">
              <CardTitle className="text-xl">Mentees who booked with you</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <div className="divide-y">
                {filteredRows.map((r) => (
                  <div key={r.key} className="flex items-center gap-4 p-5 hover:bg-muted/50 transition-colors group">
                    <Avatar className="h-11 w-11 border">
                      <AvatarImage src={r.mentee.avatar_url ?? undefined} alt={r.mentee.full_name ?? "Mentee"} />
                      <AvatarFallback className="bg-muted text-sm">{initials(r.mentee.full_name)}</AvatarFallback>
                    </Avatar>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium truncate">{r.mentee.full_name}</p>
                      <p className="text-sm text-muted-foreground truncate">{r.mentee.email}</p>
                    </div>
                    {/* Always visible on touch screens (no hover there); revealed on hover from md. */}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedMenteeId(r.mentee.id)}
                      className="md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 transition-opacity"
                    >
                      View Details
                    </Button>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      <MenteeDetailsDialog
        menteeId={selectedMenteeId}
        open={!!selectedMenteeId}
        onOpenChange={(open) => {
          if (!open) setSelectedMenteeId(null);
        }}
      />
    </AppLayout>
  );
};

export default MentorMentees;