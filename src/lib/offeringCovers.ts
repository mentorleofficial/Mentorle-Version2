import { supabase } from "@/integrations/supabase/client";

// Course covers (migration 20261215120000_mentor_offering_tools): public bucket offering-covers, each mentor writes
// only <their id>/... . Images are shrunk in the browser to at most 1600px wide WebP before upload, so the
// mentee site's Featured programs stay light.
const BUCKET = "offering-covers";
const MAX_WIDTH = 1600;
export const COVER_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MAX_COVER_BYTES = 8 * 1024 * 1024; // before shrinking

async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_WIDTH / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
  if (!blob) throw new Error("Couldn't read that image. Try a JPG or PNG.");
  return blob;
}

export async function uploadOfferingCover(mentorId: string, file: File): Promise<string> {
  if (!COVER_TYPES.includes(file.type)) throw new Error("Use a JPG, PNG or WebP image.");
  if (file.size > MAX_COVER_BYTES) throw new Error("That image is over 8 MB.");
  const blob = await shrink(file);
  const path = `${mentorId}/${crypto.randomUUID()}.webp`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/webp", cacheControl: "31536000" });
  if (error) throw error;
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

// Best effort: an old cover left behind only costs storage.
export async function removeOfferingCover(url: string | null | undefined) {
  const path = url?.split(`/${BUCKET}/`)[1];
  if (path) await supabase.storage.from(BUCKET).remove([decodeURIComponent(path)]).catch(() => {});
}
