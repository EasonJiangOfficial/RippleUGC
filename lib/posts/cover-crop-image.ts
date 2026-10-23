/**
 * Cropping an UPLOADED cover image, with sharp, at save time.
 *
 * ── Why this half is synchronous and the frame half is not ────────────────
 * An image is already pixels. sharp is already a dependency (Next uses it for
 * image optimisation), it runs inside the request, and it takes milliseconds —
 * so an uploaded cover can be cropped the moment the creator saves and
 * `coverImagePath` can keep its existing promise: IT POINTS AT THE EXACT BYTES
 * WE SEND. A video frame cannot do that, because nothing in the Next app can
 * decode a video (see lib/posts/cover-render.ts).
 *
 * ── The original is kept, and that is the point ───────────────────────────
 * The upload is stored UNCROPPED at `covers/<userId>/<videoId>.src` and the
 * crop is written to the normal key. Re-opening the picker re-crops the
 * original, so adjusting the zoom twice is not a crop of a crop. Without this
 * the second adjustment would eat the picture, one save at a time.
 */
import sharp from "sharp";
import { coverCropRect, COVER_RENDER_WIDTH, type CoverCrop } from "@/lib/posts/cover-crop";

export interface CroppedCoverImage {
  readonly bytes: Buffer;
  readonly contentType: string;
}

/**
 * Apply a crop to image bytes.
 *
 * `.rotate()` FIRST, with no argument, which applies the EXIF orientation and
 * then drops it. A phone photo is very often stored sideways with a "turn me"
 * tag, so the pixel width sharp reports before this call is not the width the
 * creator saw in the picker — cropping against it would frame the wrong part
 * of the image and look exactly like the bug this feature fixes.
 */
export async function cropCoverImage(
  input: Buffer,
  crop: CoverCrop,
): Promise<CroppedCoverImage> {
  const oriented = await sharp(input).rotate().toBuffer({ resolveWithObject: true });
  const { width, height } = oriented.info;
  const rect = coverCropRect(width, height, crop);
  const bytes = await sharp(oriented.data)
    .extract({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    })
    // Never enlarge: upscaling a cover invents detail the source never had.
    .resize({ width: COVER_RENDER_WIDTH, withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { bytes, contentType: "image/jpeg" };
}
