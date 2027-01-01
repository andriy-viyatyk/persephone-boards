// Pictures pasted into the message box: made small enough to send, and shown above it until the message is sent.
import { updateControls } from "./composer.js";
import { $, element, iconButton } from "./dom.js";
import { setViewError, setViewStatus } from "./status.js";
import { current, views } from "./store.js";

// Keep attachment limits aligned with scripts/agent-session-protocol.mjs. Source guards cap decode memory.
const LIMITS = Object.freeze({
  count: 5,
  decodedBytes: 700 * 1024,
  longSide: 1568,
  sourceBytes: 20 * 1024 * 1024,
  sourcePixels: 40_000_000,
});
const JPEG_QUALITIES = [0.88, 0.78, 0.68, 0.58];
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export const imagePayload = (images) => images.map(({ mediaType, data }) => ({ type: "image", mediaType, data }));

/** An error whose text is meant for the user. */
class ImageError extends Error {}

const readDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new ImageError(t("images.processingError")));
    reader.readAsDataURL(blob);
  });
const toBlob = (canvas, type, quality) =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new ImageError(t("images.processingError")))), type, quality);
  });

async function shrink(bitmap) {
  const scale = Math.min(1, LIMITS.longSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let blob = await toBlob(canvas, "image/png");
  for (const quality of JPEG_QUALITIES) {
    if (blob.size <= LIMITS.decodedBytes) break;
    blob = await toBlob(canvas, "image/jpeg", quality);
  }
  if (blob.size > LIMITS.decodedBytes) throw new ImageError(t("images.sizeError"));
  return blob;
}
async function prepare(file) {
  if (!IMAGE_TYPES.includes(file.type)) throw new ImageError(t("images.typeError"));
  if (file.size > LIMITS.sourceBytes) throw new ImageError(t("images.sizeError"));
  const bitmap = await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > LIMITS.sourcePixels) throw new ImageError(t("images.sizeError"));
    const isSmall = file.size <= LIMITS.decodedBytes && Math.max(bitmap.width, bitmap.height) <= LIMITS.longSide;
    const blob = isSmall ? file : await shrink(bitmap);
    const dataUrl = await readDataUrl(blob);
    return { id: crypto.randomUUID(), mediaType: blob.type, data: dataUrl.slice(dataUrl.indexOf(",") + 1), dataUrl };
  } finally {
    bitmap.close?.();
  }
}

async function addImages(view, files) {
  const generation = view.imageGeneration;
  for (const file of files) {
    setViewStatus(view, t("images.processing"), true);
    try {
      const image = await prepare(file);
      if (generation !== view.imageGeneration || !views.has(view)) continue;
      if (view.imageDraft.length >= LIMITS.count) setViewError(view, t("images.countError"));
      else view.imageDraft.push(image);
    } catch (error) {
      setViewError(view, error instanceof ImageError ? error.message : t("images.processingError"));
    } finally {
      view.imageJobs = Math.max(0, view.imageJobs - 1);
      if (!view.imageJobs && view.statusText === t("images.processing")) setViewStatus(view);
      if (view === current) updateControls();
    }
  }
}
/** The user has pasted something: pictures without a text become attachments. */
export function pasteImages(event) {
  if (event.clipboardData?.getData("text/plain")) return;
  const items = [...(event.clipboardData?.items || [])].filter((item) => item.kind === "file" && item.type.startsWith("image/"));
  const files = items.map((item) => item.getAsFile()).filter(Boolean);
  if (!files.length) return;
  event.preventDefault();
  const view = current;
  const capacity = Math.max(0, LIMITS.count - view.imageDraft.length - view.imageJobs);
  if (files.length > capacity) setViewError(view, t("images.countError"));
  const accepted = files.slice(0, capacity);
  if (!accepted.length) return;
  view.imageJobs += accepted.length;
  view.imageTask = view.imageTask.catch(() => {}).then(() => addImages(view, accepted));
  updateControls();
}

export function renderAttachments() {
  const view = current;
  const images = view?.imageDraft.length ? view.imageDraft : view?.pendingPrompt?.attachments || [];
  $("#attachments").hidden = !images.length;
  $("#group-image-warning").hidden = !images.length || !view.groupMode;
  $("#attachments").replaceChildren(
    ...images.map((image) => {
      const card = element("div", "attachment"),
        picture = element("img");
      picture.src = image.dataUrl;
      picture.alt = t("images.placeholder");
      const remove = iconButton("close", t("images.remove"), () => {
        view.imageDraft = view.imageDraft.filter((other) => other.id !== image.id);
        updateControls();
      });
      card.append(picture, remove);
      return card;
    }),
  );
}
