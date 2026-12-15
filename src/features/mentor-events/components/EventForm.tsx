import React, { useState, useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MarkdownEditor } from "@/components/ui/markdown-editor-lazy";
import { Label } from "@/components/ui/label";
import { 
  FileText, 
  Calendar, 
  Layers, 
  Settings, 
  ChevronDown, 
  ChevronUp, 
  Users, 
  User,
  Plus,
  Tag,
  AlertCircle,
  ExternalLink,
  ImageOff
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { useQuery } from "@tanstack/react-query";
import SessionManager from "./SessionManager";
import { DateField, TimeField } from "@/components/ui/ist-date-time";
import { istToday } from "@/lib/istDateTime";
import { fetchEventPayoutTerms } from "@/lib/tierPricing";
import { inr } from "@/features/payouts/usePayouts";
import type { EventProgram, EventSession } from "../api/events";
import { EVENT_SLUG_MAX, EVENT_SLUG_PATTERN, isEventSlugAvailable, slugifyEventTitle } from "../api/events";

// Where the public event pages live (mentorle.in/events/<slug>).
const PUBLIC_EVENTS_URL = "https://mentorle.in/events/";
const SUBTITLE_MAX = 120;
const HIGHLIGHTS_MAX = 6;
const HIGHLIGHT_MAX = 90;
const highlightLines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

// Timezone helpers
const getISTDateString = (date: Date | string) => {
  if (!date) return "";
  try {
    return formatInTimeZone(new Date(date), "Asia/Kolkata", "yyyy-MM-dd");
  } catch (e) {
    console.error("Error formatting IST date", e);
    return "";
  }
};

const extractISTTime = (date: Date | string) => {
  if (!date) return "";
  try {
    return formatInTimeZone(new Date(date), "Asia/Kolkata", "HH:mm");
  } catch (e) {
    console.error("Error extracting IST time", e);
    return "";
  }
};

const cleanUrl = (url: string) => {
  if (!url) return "";
  let clean = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(clean)) {
    clean = `https://${clean}`;
  }
  return clean;
};

interface EventFormProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (formData: any, imageFile: File | null) => void;
  initialData: EventProgram | null;
  isSubmitting: boolean;
}

export default function EventForm({ 
  isOpen, 
  onClose, 
  onSubmit, 
  initialData = null,
  isSubmitting 
}: EventFormProps) {
  const [formData, setFormData] = useState({
    title: "",
    subtitle: "",
    slug: "",
    highlights: "",
    description: "",
    event_type: "workshop",
    location: "Online",
    start_date: "",
    start_time: "",
    end_date: "",
    end_time: "",
    meeting_link: "",
    status: "upcoming",
    // Advanced settings
    max_participants: "",
    registration_deadline: "",
    registration_link: "",
    prerequisites: "",
    learning_outcomes: "",
    // Speaker details
    speaker_name: "",
    speaker_linkedin: "",
    speaker_github: "",
    speaker_image: "",
    price: "0"
  });

  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  // The saved banner was removed (deleted on save; a newly picked image replaces it instead).
  const [bannerRemoved, setBannerRemoved] = useState(false);
  const bannerInput = useRef<HTMLInputElement>(null);
  
  // A single range over several dates (12 Dec 10:00 → 14 Dec 17:00, end time after start time) is shown on
  // mentorle.in as one session a day (the database's event_days()); the form says so.
  const rangeDays = (() => {
    const { start_date, end_date, start_time, end_time } = formData;
    if (!start_date || !end_date || !start_time || !end_time || end_time <= start_time) return 1;
    const days = Math.round((Date.parse(`${end_date}T00:00:00Z`) - Date.parse(`${start_date}T00:00:00Z`)) / 86_400_000) + 1;
    return days > 1 && days <= 31 ? days : 1;
  })();

  // Multi-session state
  const [isMultiSession, setIsMultiSession] = useState(false);
  const [sessions, setSessions] = useState<EventSession[]>([]);
  
  // Advanced settings toggle
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [plusEligible, setPlusEligible] = useState(false);
  const { data: payoutTerms } = useQuery({ queryKey: ["event-payout-terms"], queryFn: fetchEventPayoutTerms, staleTime: 5 * 60_000 });

  // Set when the chosen web address turns out to be taken (checked on submit).
  const [slugTakenError, setSlugTakenError] = useState<string | null>(null);
  const [checkingSlug, setCheckingSlug] = useState(false);

  // Initialize form with existing data when editing
  useEffect(() => {
    if (initialData) {
      setFormData({
        title: initialData.title || "",
        subtitle: initialData.subtitle || "",
        slug: initialData.slug || "",
        highlights: (initialData.highlights ?? []).join("\n"),
        description: initialData.description || "",
        event_type: initialData.event_type || "workshop",
        location: initialData.location || "Online",
        start_date: initialData.start_date ? getISTDateString(initialData.start_date) : "",
        start_time: initialData.start_date ? extractISTTime(initialData.start_date) : "",
        end_date: initialData.end_date ? getISTDateString(initialData.end_date) : "",
        end_time: initialData.end_date ? extractISTTime(initialData.end_date) : "",
        meeting_link: initialData.meeting_link || "",
        status: initialData.status || "upcoming",
        // Advanced settings
        max_participants: initialData.max_participants ? String(initialData.max_participants) : "",
        registration_deadline: initialData.registration_deadline ? getISTDateString(initialData.registration_deadline) : "",
        registration_link: initialData.registration_link || "",
        prerequisites: initialData.prerequisites || "",
        learning_outcomes: initialData.learning_outcomes || "",
        // Speaker details
        speaker_name: initialData.speaker_name || "",
        speaker_linkedin: initialData.speaker_linkedin || "",
        speaker_github: initialData.speaker_github || "",
        speaker_image: initialData.speaker_image || "",
        price: initialData.price != null ? String(initialData.price) : "0"
      });
      setImagePreview(initialData.banner_image_url || null);
      setImageFile(null);
      setBannerRemoved(false);
      setPlusEligible(initialData.plus_eligible ?? false);

      // Check if event has sessions
      if (initialData.sessions && initialData.sessions.length > 0) {
        setIsMultiSession(true);
        setSessions(initialData.sessions);
      } else {
        setIsMultiSession(false);
        setSessions([]);
      }
      
      // Show advanced settings if any are filled
      if (initialData.max_participants || initialData.registration_deadline || 
          initialData.registration_link || initialData.prerequisites || 
          initialData.learning_outcomes || initialData.speaker_name || initialData.highlights?.length) {
        setShowAdvanced(true);
      }
    } else {
      resetForm();
    }
  }, [initialData, isOpen]);

  const resetForm = () => {
    setFormData({
      title: "",
      subtitle: "",
      slug: "",
      highlights: "",
      description: "",
      event_type: "workshop",
      location: "Online",
      start_date: "",
      start_time: "",
      end_date: "",
      end_time: "",
      meeting_link: "",
      status: "upcoming",
      // Advanced settings
      max_participants: "",
      registration_deadline: "",
      registration_link: "",
      prerequisites: "",
      learning_outcomes: "",
      // Speaker details
      speaker_name: "",
      speaker_linkedin: "",
      speaker_github: "",
      speaker_image: "",
      price: "0"
    });
    setImageFile(null);
    setImagePreview(null);
    setBannerRemoved(false);
    setIsMultiSession(false);
    setShowAdvanced(false);
    setSessions([]);
    setPlusEligible(false);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    if (name === "slug") setSlugTakenError(null);
    setFormData(prev => ({
      ...prev,
      [name]: value
    }));
  };

  const setField = (name: keyof typeof formData, value: string) => setFormData((prev) => ({ ...prev, [name]: value }));

  const removeImage = () => {
    setImageFile(null);
    setImagePreview(null);
    setBannerRemoved(!!initialData?.banner_image_url);
    if (bannerInput.current) bannerInput.current.value = "";
  };

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setImageFile(file);
      setBannerRemoved(false);
      const reader = new FileReader();
      reader.onloadend = () => {
        setImagePreview(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleSessionModeToggle = (multiSession: boolean) => {
    setIsMultiSession(multiSession);
    if (!multiSession) {
      setSessions([]);
    }
  };

  // Get schedule validation error if any
  const getValidationError = () => {
    if (!formData.title) return "Title is required";
    if (!formData.description) return "Description is required";
    if (formData.subtitle.trim().length > SUBTITLE_MAX) return `Subtitle must be ${SUBTITLE_MAX} characters or fewer`;
    const slug = formData.slug.trim();
    if (slug && (!EVENT_SLUG_PATTERN.test(slug) || slug.length > EVENT_SLUG_MAX)) {
      return `Web address can only use lowercase letters, numbers and single hyphens (up to ${EVENT_SLUG_MAX} characters)`;
    }
    if (slugTakenError) return slugTakenError;
    const highlights = highlightLines(formData.highlights);
    if (highlights.length > HIGHLIGHTS_MAX) return `Add up to ${HIGHLIGHTS_MAX} highlights`;
    if (highlights.some((line) => line.length > HIGHLIGHT_MAX)) return `Keep each highlight under ${HIGHLIGHT_MAX} characters`;

    if (isMultiSession) {
      if (sessions.length === 0) return "At least one session is required";
      for (let i = 0; i < sessions.length; i++) {
        const s = sessions[i];
        if (!s.date || !s.start_time || !s.end_time) {
          return `Session ${i + 1} has incomplete details`;
        }
        if (s.start_time >= s.end_time) {
          return `Session ${i + 1} start time must be before end time`;
        }
        // If creating a new event, verify session date isn't in the past
        if (!initialData) {
          const sessionDate = new Date(`${s.date}T00:00:00`);
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          if (sessionDate < today) {
            return `Session ${i + 1} cannot be scheduled in the past`;
          }
        }
      }
      if (formData.registration_deadline) {
        // Find first session date
        const sortedDates = [...sessions].map(s => s.date).sort();
        const firstSessionDate = sortedDates[0];
        if (formData.registration_deadline > firstSessionDate) {
          return "Registration deadline must be before or on the first session date";
        }
      }
    } else {
      if (!formData.start_date || !formData.start_time) return "Start date and time are required";
      if (!formData.end_date || !formData.end_time) return "End date and time are required";

      const start = new Date(`${formData.start_date}T${formData.start_time}`);
      const end = new Date(`${formData.end_date}T${formData.end_time}`);

      if (start >= end) {
        return "End date/time must be after start date/time";
      }

      // If creating a new event, start date/time must be in the future
      if (!initialData) {
        const now = new Date();
        if (start < now) {
          return "Event start time cannot be in the past";
        }
      }

      if (formData.registration_deadline) {
        const deadline = new Date(`${formData.registration_deadline}T23:59:59`);
        if (deadline > start) {
          return "Registration deadline must be before or on the event start date";
        }
      }
    }

    if (formData.meeting_link && !/^https?:\/\//i.test(formData.meeting_link)) {
      return "Meeting link must be a valid URL starting with http:// or https://";
    }
    if (formData.registration_link && !/^https?:\/\//i.test(formData.registration_link)) {
      return "External registration link must be a valid URL starting with http:// or https://";
    }
    if (formData.speaker_image && !/^https?:\/\//i.test(formData.speaker_image)) {
      return "Speaker Image URL must be a valid URL starting with http:// or https://";
    }
    if (formData.speaker_linkedin) {
      const cleaned = cleanUrl(formData.speaker_linkedin);
      if (!/linkedin\.com\/(in|pub)\//i.test(cleaned)) {
        return "Speaker LinkedIn link must be a valid linkedin.com/in/... or /pub/... URL";
      }
    }
    if (formData.speaker_github) {
      const cleaned = cleanUrl(formData.speaker_github);
      if (!/github\.com\//i.test(cleaned)) {
        return "Speaker GitHub link must be a valid github.com/... URL";
      }
    }

    return null;
  };

  // Check if form is valid for submission
  const isFormValid = () => {
    return getValidationError() === null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!isFormValid()) {
      return;
    }

    // A chosen (or changed) web address must not belong to another event. Empty = generated from the title.
    const slug = formData.slug.trim();
    if (slug && slug !== initialData?.slug) {
      setCheckingSlug(true);
      const available = await isEventSlugAvailable(slug, initialData?.id).catch(() => true);
      setCheckingSlug(false);
      if (!available) {
        setSlugTakenError("That web address is already used by another event. Choose a different one.");
        return;
      }
    }
    
    const validSessions = isMultiSession 
      ? sessions.filter(s => s.date && s.start_time && s.end_time)
      : [];
    
    const submitData = {
      ...formData,
      speaker_linkedin: formData.speaker_linkedin ? cleanUrl(formData.speaker_linkedin) : "",
      speaker_github: formData.speaker_github ? cleanUrl(formData.speaker_github) : "",
      plus_eligible: plusEligible,
      sessions: validSessions,
      subtitle: formData.subtitle.trim(),
      slug,
      highlights: highlightLines(formData.highlights)
    };
    
    onSubmit({ ...submitData, remove_banner: bannerRemoved && !imageFile }, imageFile);
  };

  const selectStyle = "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 mt-1.5";

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold">
            {initialData ? "Edit Event" : "Create New Event"}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Step 1: Event Basics */}
          <div className="bg-muted/30 border rounded-lg p-5">
            <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
              <FileText className="h-4 w-4 text-muted-foreground" />
              Event Basics
            </h3>
            
            <div className="space-y-4">
              <div>
                <Label htmlFor="title">Event Title *</Label>
                <Input
                  id="title"
                  name="title"
                  value={formData.title}
                  onChange={handleInputChange}
                  placeholder="e.g., Introduction to React Workshop"
                  required
                  className="mt-1.5"
                />
              </div>

              <div>
                <Label htmlFor="subtitle">Subtitle</Label>
                <Input
                  id="subtitle"
                  name="subtitle"
                  value={formData.subtitle}
                  onChange={handleInputChange}
                  placeholder="One line under the title, e.g., Building your tech future with Mentorle"
                  maxLength={SUBTITLE_MAX}
                  className="mt-1.5"
                />
                <p className="text-xs text-muted-foreground mt-1">Shown under the title on the mentorle.in event page. Optional.</p>
              </div>

              <div>
                <Label htmlFor="slug">Web address</Label>
                <div className="mt-1.5 flex items-stretch overflow-hidden rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2">
                  <span className="flex items-center border-r border-input bg-muted px-3 text-sm text-muted-foreground whitespace-nowrap">mentorle.in/events/</span>
                  <input
                    id="slug"
                    name="slug"
                    value={formData.slug}
                    onChange={(e) => {
                      setSlugTakenError(null);
                      const value = e.target.value.toLowerCase().replace(/\s+/g, "-");
                      setFormData((prev) => ({ ...prev, slug: value }));
                    }}
                    placeholder={slugifyEventTitle(formData.title || "your event title")}
                    maxLength={EVENT_SLUG_MAX}
                    autoCapitalize="none"
                    spellCheck={false}
                    className="h-10 min-w-0 flex-1 bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground"
                  />
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {formData.slug.trim() ? "Lowercase letters, numbers and hyphens." : "Leave empty to use the title."}
                  {initialData?.slug && formData.slug.trim() && formData.slug.trim() !== initialData.slug && (initialData.participant_count ?? 0) > 0 && (
                    <span className="block mt-1 text-amber-700">
                      {initialData.participant_count} {initialData.participant_count === 1 ? "person has" : "people have"} registered. Links already shared to the old address will stop working.
                    </span>
                  )}
                  {initialData?.slug && (
                    <a href={`${PUBLIC_EVENTS_URL}${initialData.slug}`} target="_blank" rel="noopener noreferrer" className="mt-1 flex w-fit items-center gap-1 text-primary hover:underline">
                      View on mentorle.in <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </p>
              </div>

              <div>
                <Label htmlFor="description">Description *</Label>
                <div className="mt-1.5">
                  <MarkdownEditor
                    value={formData.description}
                    onChange={(value) => setFormData(prev => ({ ...prev, description: value }))}
                    placeholder="Describe what attendees will learn..."
                    rows={5}
                  />
                  <p className="text-xs text-right text-muted-foreground mt-1">{formData.description.length} chars</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="event_type">Event Type *</Label>
                  <select
                    id="event_type"
                    name="event_type"
                    value={formData.event_type}
                    onChange={handleInputChange}
                    className={selectStyle}
                    required
                  >
                    <option value="workshop">Workshop</option>
                    <option value="bootcamp">Bootcamp</option>
                    <option value="guest_session">Guest Session</option>
                    <option value="event">Event</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div>
                  <Label htmlFor="status">Status *</Label>
                  <select
                    id="status"
                    name="status"
                    value={formData.status}
                    onChange={handleInputChange}
                    className={selectStyle}
                    required
                  >
                    <option value="upcoming">Upcoming</option>
                    <option value="ongoing">Ongoing</option>
                    <option value="completed">Completed</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
              </div>

              {/* Featured Image */}
              <div>
                <Label htmlFor="banner_image">Featured Image</Label>
                <Input
                  ref={bannerInput}
                  id="banner_image"
                  type="file"
                  accept="image/*"
                  onChange={handleImageSelect}
                  className="mt-1.5 cursor-pointer file:text-primary file:font-semibold"
                />
                {imagePreview && (
                  <div className="mt-3 space-y-2">
                    <img
                      src={imagePreview}
                      alt="Preview"
                      className="w-full h-36 object-cover rounded-lg border shadow-sm"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:text-destructive hover:bg-destructive/10"
                      onClick={removeImage}
                    >
                      <ImageOff className="h-3.5 w-3.5 mr-1.5" /> Remove image
                    </Button>
                  </div>
                )}
                {bannerRemoved && !imagePreview && (
                  <p className="mt-2 text-xs text-muted-foreground">The image is removed when you save.</p>
                )}
              </div>
            </div>
          </div>

          {/* Pricing & Plus */}
          <div className="bg-muted/30 border rounded-lg p-5">
            <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
              <Tag className="h-4 w-4 text-muted-foreground" />
              Pricing
            </h3>
            <div className="space-y-4">
              <div>
                <Label htmlFor="price">Price (INR)</Label>
                <Input
                  id="price"
                  name="price"
                  type="number"
                  min="0"
                  value={formData.price}
                  onChange={handleInputChange}
                  placeholder="0 = free"
                  className="mt-1.5"
                />
                <p className="text-xs text-muted-foreground mt-1">Leave 0 for a free event. Paid events require payment to register.</p>
                {payoutTerms && Number(formData.price) > 0 && (
                  <p className="text-xs font-medium mt-1">
                    You earn {inr(Number(formData.price) - Math.round(Number(formData.price) * payoutTerms.commission_percent) / 100)} per paid registration
                    (Mentorle keeps {payoutTerms.commission_percent}%).
                  </p>
                )}
              </div>
              <div className="flex items-center justify-between rounded-lg border bg-background p-3">
                <div className="space-y-0.5 pr-3">
                  <Label>Available under Mentorle Plus</Label>
                  <p className="text-xs text-muted-foreground">Plus members can register free using a monthly session — you're paid the same as for a paid ticket.</p>
                </div>
                <Switch
                  checked={plusEligible}
                  onCheckedChange={setPlusEligible}
                />
              </div>
            </div>
          </div>

          {/* Session Mode Toggle */}
          <div className="bg-muted/30 border rounded-lg p-5">
            <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
              <Layers className="h-4 w-4 text-muted-foreground" />
              Session Type
            </h3>
            
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => handleSessionModeToggle(false)}
                className={`flex-1 p-4 rounded-lg border-2 text-left transition-all ${
                  !isMultiSession 
                    ? 'border-primary bg-primary/5 text-primary' 
                    : 'border-border bg-card hover:border-muted-foreground/30 text-card-foreground'
                }`}
              >
                <div className="font-semibold text-sm">Single Session</div>
                <div className="text-xs text-muted-foreground mt-1">
                  One-time event with fixed date and time
                </div>
              </button>
              
              <button
                type="button"
                onClick={() => handleSessionModeToggle(true)}
                className={`flex-1 p-4 rounded-lg border-2 text-left transition-all ${
                  isMultiSession 
                    ? 'border-primary bg-primary/5 text-primary' 
                    : 'border-border bg-card hover:border-muted-foreground/30 text-card-foreground'
                }`}
              >
                <div className="font-semibold text-sm">Multiple Sessions</div>
                <div className="text-xs text-muted-foreground mt-1">
                  Event series spanning multiple dates
                </div>
              </button>
            </div>
          </div>

          {/* Schedule - Single Session */}
          {!isMultiSession && (
            <div className="bg-muted/30 border rounded-lg p-5">
              <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
                <Calendar className="h-4 w-4 text-muted-foreground" />
                Schedule (IST)
              </h3>
              
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="start_date">Start Date *</Label>
                    <DateField
                      id="start_date"
                      value={formData.start_date}
                      onChange={(v) =>
                        // The end day follows a start moved past it (most events are one day).
                        setFormData((prev) => ({ ...prev, start_date: v, end_date: !prev.end_date || prev.end_date < v ? v : prev.end_date }))
                      }
                      className="mt-1.5"
                    />
                  </div>
                  <div>
                    <Label htmlFor="start_time">Start Time *</Label>
                    <TimeField
                      id="start_time"
                      value={formData.start_time}
                      date={formData.start_date}
                      onChange={(v) => setField("start_time", v)}
                      className="mt-1.5"
                    />
                  </div>
                </div>

                {rangeDays > 1 && (
                  <p className="text-sm text-muted-foreground bg-muted/50 border p-3 rounded-lg">
                    This runs over {rangeDays} days. Attendees see it on mentorle.in as a {rangeDays}-day event, {formData.start_time}–{formData.end_time} each day,
                    and get a reminder before every day. For different times or links per day, use Multiple Sessions.
                  </p>
                )}

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="end_date">End Date *</Label>
                    <DateField
                      id="end_date"
                      value={formData.end_date}
                      min={formData.start_date && formData.start_date > istToday() ? formData.start_date : istToday()}
                      onChange={(v) => setField("end_date", v)}
                      className="mt-1.5"
                    />
                  </div>
                  <div>
                    <Label htmlFor="end_time">End Time *</Label>
                    <TimeField
                      id="end_time"
                      value={formData.end_time}
                      date={formData.end_date}
                      after={formData.end_date && formData.end_date === formData.start_date ? formData.start_time : undefined}
                      onChange={(v) => setField("end_time", v)}
                      className="mt-1.5"
                    />
                  </div>
                </div>

                <div>
                  <Label htmlFor="location">Location (Optional)</Label>
                  <Input
                    id="location"
                    name="location"
                    value={formData.location}
                    onChange={handleInputChange}
                    placeholder="e.g., Online, Zoom, or venue address"
                    className="mt-1.5"
                  />
                </div>

                <div>
                  <Label htmlFor="meeting_link">Meeting Link</Label>
                  <Input
                    id="meeting_link"
                    name="meeting_link"
                    type="url"
                    value={formData.meeting_link}
                    onChange={handleInputChange}
                    placeholder="https://zoom.us/j/... or Google Meet link"
                    className="mt-1.5"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Schedule - Multiple Sessions */}
          {isMultiSession && (
            <div className="bg-muted/30 border rounded-lg p-5">
              <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
                <Calendar className="h-4 w-4 text-muted-foreground" />
                Sessions (IST)
              </h3>
              
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Attendees register once for every session. mentorle.in shows them the full schedule with each session&apos;s join link,
                  and emails a reminder 30 minutes before each one.
                </p>
                <div>
                  <Label htmlFor="location">Location (applies to all sessions)</Label>
                  <Input
                    id="location"
                    name="location"
                    value={formData.location}
                    onChange={handleInputChange}
                    placeholder="e.g., Online or venue address"
                    className="mt-1.5"
                  />
                </div>
                
                <SessionManager 
                  sessions={sessions} 
                  onChange={setSessions} 
                />
                
                {sessions.length === 0 && (
                  <p className="text-sm text-yellow-600 bg-yellow-500/10 border border-yellow-500/20 p-3 rounded-lg">
                    Add at least one session to create a multi-session event.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Advanced Settings (Collapsible) */}
          <div className="border rounded-lg bg-card">
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="w-full flex items-center justify-between p-4 text-left hover:bg-muted/50 transition-colors rounded-lg"
            >
              <div className="flex items-center gap-2">
                <Settings className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-semibold text-foreground">Advanced Settings</span>
                <span className="text-xs text-muted-foreground">(Optional)</span>
              </div>
              {showAdvanced ? (
                <ChevronUp className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              )}
            </button>
            
            {showAdvanced && (
              <div className="p-5 pt-0 space-y-6 border-t border-border">
                {/* Registration Settings */}
                <div className="space-y-4 pt-4">
                  <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Users className="h-4 w-4 text-muted-foreground" />
                    Registration Settings
                  </h4>
                  
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="max_participants">Max Participants</Label>
                      <Input
                        id="max_participants"
                        name="max_participants"
                        type="number"
                        min="1"
                        value={formData.max_participants}
                        onChange={handleInputChange}
                        placeholder="e.g., 50"
                        className="mt-1.5"
                      />
                    </div>
                    <div>
                      <Label htmlFor="registration_deadline">Registration Deadline</Label>
                      <DateField
                        id="registration_deadline"
                        value={formData.registration_deadline}
                        max={(isMultiSession ? [...sessions].map((s) => s.date).filter(Boolean).sort()[0] : formData.start_date) || undefined}
                        placeholder="No deadline"
                        onChange={(v) => setField("registration_deadline", v)}
                        className="mt-1.5"
                      />
                      {formData.registration_deadline && (
                        <button type="button" onClick={() => setField("registration_deadline", "")} className="mt-1 text-xs text-muted-foreground underline-offset-2 hover:underline">
                          Remove deadline
                        </button>
                      )}
                    </div>
                  </div>
                  
                  <div>
                    <Label htmlFor="registration_link">External Registration Link</Label>
                    <Input
                      id="registration_link"
                      name="registration_link"
                      type="url"
                      value={formData.registration_link}
                      onChange={handleInputChange}
                      placeholder="https://forms.google.com/..."
                      className="mt-1.5"
                    />
                    <p className="text-xs text-muted-foreground mt-1">Optional: Link to external registration form</p>
                  </div>
                </div>

                {/* Content Details */}
                <div className="space-y-4">
                  <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <FileText className="h-4 w-4 text-muted-foreground" />
                    Content Details
                  </h4>
                  
                  <div>
                    <Label htmlFor="prerequisites">Prerequisites</Label>
                    <Textarea
                      id="prerequisites"
                      name="prerequisites"
                      value={formData.prerequisites}
                      onChange={handleInputChange}
                      placeholder="What should attendees know beforehand?"
                      className="mt-1.5"
                      rows={2}
                    />
                  </div>
                  
                  <div>
                    <Label htmlFor="learning_outcomes">Learning Outcomes</Label>
                    <Textarea
                      id="learning_outcomes"
                      name="learning_outcomes"
                      value={formData.learning_outcomes}
                      onChange={handleInputChange}
                      placeholder="What will attendees learn from this event?"
                      className="mt-1.5"
                      rows={2}
                    />
                  </div>

                  <div>
                    <Label htmlFor="highlights">Highlights</Label>
                    <Textarea
                      id="highlights"
                      name="highlights"
                      value={formData.highlights}
                      onChange={handleInputChange}
                      placeholder={"One per line, e.g.\nNetworking with 500+ students\nLive Q&A with the speaker"}
                      className="mt-1.5"
                      rows={3}
                    />
                    <p className="text-xs text-muted-foreground mt-1">Up to {HIGHLIGHTS_MAX}, one per line. Shown as "Event Highlights" on mentorle.in.</p>
                  </div>
                </div>

                {/* Speaker Details */}
                <div className="space-y-4">
                  <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <User className="h-4 w-4 text-muted-foreground" />
                    Speaker Details
                  </h4>
                  
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="speaker_name">Speaker Name</Label>
                      <Input
                        id="speaker_name"
                        name="speaker_name"
                        value={formData.speaker_name}
                        onChange={handleInputChange}
                        placeholder="John Doe"
                        className="mt-1.5"
                      />
                    </div>
                    <div>
                      <Label htmlFor="speaker_image">Speaker Image URL</Label>
                      <Input
                        id="speaker_image"
                        name="speaker_image"
                        type="url"
                        value={formData.speaker_image}
                        onChange={handleInputChange}
                        placeholder="https://..."
                        className="mt-1.5"
                      />
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="speaker_linkedin">Speaker LinkedIn</Label>
                      <Input
                        id="speaker_linkedin"
                        name="speaker_linkedin"
                        type="text"
                        value={formData.speaker_linkedin}
                        onChange={handleInputChange}
                        placeholder="https://linkedin.com/in/..."
                        className="mt-1.5"
                      />
                    </div>
                    <div>
                      <Label htmlFor="speaker_github">Speaker GitHub</Label>
                      <Input
                        id="speaker_github"
                        name="speaker_github"
                        type="text"
                        value={formData.speaker_github}
                        onChange={handleInputChange}
                        placeholder="https://github.com/..."
                        className="mt-1.5"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
          {getValidationError() && (
            <div className="text-sm text-destructive font-medium bg-destructive/10 border border-destructive/20 p-3 rounded-lg flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {getValidationError()}
            </div>
          )}

          <DialogFooter className="gap-2 pt-2 border-t">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button 
              type="submit" 
              disabled={isSubmitting || checkingSlug || !isFormValid()}
            >
              {isSubmitting || checkingSlug ? "Saving..." : initialData ? "Update Event" : "Create Event"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
