"use client";

/**
 * Community leader Course builder. Create courses → modules → lessons,
 * publish, and fill each lesson's independent content slots (signed Supabase
 * upload for video/PDF, inline textarea for text). Editorial/flat styling.
 * Backed by /api/community/courses/*.
 *
 * MULTI-FORMAT (owner 2026-07-24): a lesson is no longer ONE of video/PDF/
 * text — it may carry any combination of the three. `contentType` is gone;
 * presence is derived server-side and projected as hasVideo/hasPdf/hasText.
 */
import { useCallback, useEffect, useState } from "react";
import { GraduationCap, Plus, Trash2, Upload, Loader2, Eye, EyeOff, Pencil } from "lucide-react";
import {
  OrgResourcePicker,
  useOrgResourceCatalog,
  type OrgResourceOpt,
} from "@/components/org/OrgResourcePicker";

interface Resource {
  label: string;
  url: string;
}
interface Lesson {
  id: string;
  title: string;
  description: string | null;
  videoPath: string | null;
  pdfPath: string | null;
  textContent: string | null;
  durationSec: number | null;
  resources: Resource[] | null;
  sortOrder: number;
  hasVideo: boolean;
  hasPdf: boolean;
  hasText: boolean;
  // No member sees this lesson and it can't be linked to a roadmap step until
  // it gains content — a normal to-do state, not an error (24 of 35
  // production lessons are empty today).
  isEmpty: boolean;
  orgResources?: { id: string; kind: string; title: string }[];
}
interface CourseModule {
  id: string;
  title: string;
  summary: string | null;
  sortOrder: number;
  lessons: Lesson[];
}
interface Course {
  id: string;
  title: string;
  summary: string | null;
  published: boolean;
  modules: CourseModule[];
}

async function api(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data?.error ?? "Request failed") as Error & { code?: string };
    err.code = data?.code;
    throw err;
  }
  return res.json();
}

export default function CourseBuilderPage() {
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [newCourse, setNewCourse] = useState("");
  // Hoisted ONE level above every lesson row (mirrors the roadmap builder's
  // `resourceCatalog` prop-threading, app/community/roadmap/page.tsx) — each
  // `LessonRow` used to call `useOrgResourceCatalog()` itself, firing one
  // `GET /api/org/resources?all=1` PER LESSON (35+ identical requests on a
  // real course). Fetched once here and threaded down instead.
  const { resources: resourceCatalog } = useOrgResourceCatalog();

  const reload = useCallback(async () => {
    try {
      const data = await api("/api/community/courses", "GET");
      setCourses(data.courses ?? []);
    } catch {
      /* surfaced inline by individual actions */
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  async function createCourse() {
    if (!newCourse.trim()) return;
    await api("/api/community/courses", "POST", { title: newCourse.trim() });
    setNewCourse("");
    void reload();
  }

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-5 py-8">
      <header className="mb-6 flex items-center gap-2">
        <GraduationCap className="h-6 w-6 text-[var(--color-primary)]" />
        <h1 className="text-2xl font-semibold text-themed">Course</h1>
      </header>

      <div className="mb-8 flex gap-2 rounded-xl surface-card p-4">
        <input
          value={newCourse}
          onChange={(e) => setNewCourse(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void createCourse()}
          placeholder="New course title…"
          className="flex-1 rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40"
        />
        <button
          onClick={() => void createCourse()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] hover:opacity-90"
        >
          <Plus className="h-4 w-4" /> Add course
        </button>
      </div>

      {courses.length === 0 && (
        <p className="text-sm text-themed-muted">No courses yet — create your first one above.</p>
      )}

      <div className="space-y-6">
        {courses.map((course) => (
          <CourseCard
            key={course.id}
            course={course}
            onChange={reload}
            resourceCatalog={resourceCatalog}
          />
        ))}
      </div>
    </div>
  );
}

function CourseCard({
  course,
  onChange,
  resourceCatalog,
}: {
  course: Course;
  onChange: () => void;
  resourceCatalog: OrgResourceOpt[];
}) {
  const [newModule, setNewModule] = useState("");

  return (
    <section className="rounded-2xl surface-card p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-themed">{course.title}</h2>
        <div className="flex items-center gap-2">
          <button
            onClick={async () => {
              await api(`/api/community/courses/${course.id}`, "PATCH", { published: !course.published });
              onChange();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              course.published
                ? "bg-emerald-500/15 text-emerald-500"
                : "surface-secondary text-themed-muted"
            }`}
          >
            {course.published ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {course.published ? "Published" : "Draft"}
          </button>
          <button
            onClick={async () => {
              if (!confirm("Delete this course and all its modules/lessons?")) return;
              await api(`/api/community/courses/${course.id}`, "DELETE");
              onChange();
            }}
            className="rounded-lg p-1.5 text-red-400/70 hover:bg-red-500/10 hover:text-red-400"
            aria-label="Delete course"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mt-4 space-y-4">
        {course.modules.map((m) => (
          <ModuleBlock
            key={m.id}
            module={m}
            onChange={onChange}
            resourceCatalog={resourceCatalog}
          />
        ))}
      </div>

      <div className="mt-4 flex gap-2">
        <input
          value={newModule}
          onChange={(e) => setNewModule(e.target.value)}
          placeholder="New module / section title…"
          className="flex-1 rounded-lg border border-themed bg-transparent px-3 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none"
        />
        <button
          onClick={async () => {
            if (!newModule.trim()) return;
            await api("/api/community/courses/modules", "POST", { courseId: course.id, title: newModule.trim() });
            setNewModule("");
            onChange();
          }}
          className="inline-flex items-center gap-1 rounded-lg surface-secondary px-3 py-1.5 text-sm text-themed-muted hover:text-themed"
        >
          <Plus className="h-4 w-4" /> Section
        </button>
      </div>
    </section>
  );
}

function ModuleBlock({
  module: mod,
  onChange,
  resourceCatalog,
}: {
  module: CourseModule;
  onChange: () => void;
  resourceCatalog: OrgResourceOpt[];
}) {
  const [newLesson, setNewLesson] = useState("");
  // Inline rename — mirrors LessonRow's edit pattern (PATCH the title, falling
  // back to the current title on an emptied/whitespace-only input so a stray
  // clear-and-blur can never send an empty PATCH; the server also rejects an
  // empty title with 400 as a second line of defense).
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(mod.title);

  async function saveTitle() {
    await api(`/api/community/courses/modules/${mod.id}`, "PATCH", {
      title: title.trim() || mod.title,
    });
    setEditing(false);
    onChange();
  }

  return (
    <div className="rounded-xl border border-themed p-4">
      <div className="flex items-center justify-between gap-2">
        {editing ? (
          <div className="flex flex-1 items-center gap-2">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveTitle();
                if (e.key === "Escape") {
                  setEditing(false);
                  setTitle(mod.title);
                }
              }}
              autoFocus
              placeholder="Section title"
              className="flex-1 rounded-md border border-themed bg-transparent px-2.5 py-1 text-sm font-semibold text-themed focus:outline-none"
            />
            <button
              onClick={() => void saveTitle()}
              className="rounded-md bg-[var(--color-primary)] px-2.5 py-1 text-xs font-medium text-[var(--color-primary-foreground)] hover:opacity-90"
            >
              Save
            </button>
            <button
              onClick={() => {
                setEditing(false);
                setTitle(mod.title);
              }}
              className="rounded-md surface-card px-2.5 py-1 text-xs text-themed-muted hover:text-themed"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setEditing(true)}
            className="group flex min-w-0 flex-1 items-center gap-1.5 text-left"
            title="Edit section"
          >
            <h3 className="truncate text-sm font-semibold text-themed group-hover:underline">
              {mod.title}
            </h3>
            <Pencil className="h-3 w-3 shrink-0 text-themed-dim opacity-0 group-hover:opacity-100" />
          </button>
        )}
        <button
          onClick={async () => {
            if (!confirm("Delete this section + its lessons?")) return;
            await api(`/api/community/courses/modules/${mod.id}`, "DELETE");
            onChange();
          }}
          className="inline-flex shrink-0 min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-red-400/70 hover:text-red-400"
          aria-label="Delete section"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <ul className="mt-3 space-y-2">
        {mod.lessons.map((l) => (
          <LessonRow
            key={l.id}
            lesson={l}
            onChange={onChange}
            resourceCatalog={resourceCatalog}
          />
        ))}
      </ul>

      <div className="mt-3 flex gap-2">
        <input
          value={newLesson}
          onChange={(e) => setNewLesson(e.target.value)}
          placeholder="New lesson title…"
          className="flex-1 rounded-lg border border-themed bg-transparent px-3 py-1.5 text-xs text-themed placeholder:text-themed-dim focus:outline-none"
        />
        <button
          onClick={async () => {
            if (!newLesson.trim()) return;
            await api("/api/community/courses/lessons", "POST", { moduleId: mod.id, title: newLesson.trim() });
            setNewLesson("");
            onChange();
          }}
          className="inline-flex items-center gap-1 rounded-lg surface-secondary px-2.5 py-1.5 text-xs text-themed-muted hover:text-themed"
        >
          <Plus className="h-3.5 w-3.5" /> Lesson
        </button>
      </div>
    </div>
  );
}

function LessonRow({
  lesson,
  onChange,
  resourceCatalog: catalog,
}: {
  lesson: Lesson;
  onChange: () => void;
  resourceCatalog: OrgResourceOpt[];
}) {
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(lesson.title);
  const [desc, setDesc] = useState(lesson.description ?? "");
  const [text, setText] = useState(lesson.textContent ?? "");
  const [error, setError] = useState<string | null>(null);
  const [orgResourceIds, setOrgResourceIds] = useState<string[]>(
    (lesson.orgResources ?? []).map((r) => r.id),
  );
  const [savingResources, setSavingResources] = useState(false);

  // Keep local selection in sync when the parent reloads the lesson tree.
  useEffect(() => {
    setOrgResourceIds((lesson.orgResources ?? []).map((r) => r.id));
  }, [lesson.orgResources]);

  async function saveOrgResources(ids: string[]) {
    setOrgResourceIds(ids);
    setSavingResources(true);
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
        orgResourceIds: ids,
      });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update resources");
      setOrgResourceIds((lesson.orgResources ?? []).map((r) => r.id));
    } finally {
      setSavingResources(false);
    }
  }

  async function save() {
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
        title: title.trim() || lesson.title,
        description: desc.trim() || null,
        textContent: text.trim() || null,
      });
      setEditing(false);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    }
  }

  function cancelEdit() {
    setEditing(false);
    setTitle(lesson.title);
    setDesc(lesson.description ?? "");
    setText(lesson.textContent ?? "");
    setError(null);
  }

  // Upload a video or PDF: signed PUT to Supabase, then PATCH the matching
  // path. The two slots are fully independent — uploading one never touches
  // the other, and neither sends the retired `contentType` discriminator.
  async function uploadFile(file: File, kind: "video" | "pdf") {
    const setUploading = kind === "video" ? setUploadingVideo : setUploadingPdf;
    setUploading(true);
    setError(null);
    try {
      const ext = file.name.split(".").pop()?.toLowerCase();
      const fallbackType = kind === "pdf" ? "application/pdf" : "video/mp4";
      const { uploadUrl, path } = await api(
        `/api/community/courses/lessons/${lesson.id}/upload-url`,
        "POST",
        { contentType: file.type || fallbackType, ext, sizeBytes: file.size },
      );
      const put = await fetch(uploadUrl, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": file.type || fallbackType },
      });
      if (!put.ok) throw new Error("Upload failed");
      if (kind === "video") {
        const durationSec = await readDuration(file).catch(() => null);
        await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
          videoPath: path,
          durationSec,
        });
      } else {
        await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", { pdfPath: path });
      }
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  // Removing one slot's content is independent of the other two — and is
  // exactly what can hit the server's "lesson_would_be_empty" guard when it's
  // the last format standing. Surfaced inline; never alert()'d, never swallowed.
  async function removeVideo() {
    if (!confirm("Remove this lesson's video?")) return;
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
        videoPath: null,
        durationSec: null,
      });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove the video");
    }
  }

  async function removePdf() {
    if (!confirm("Remove this lesson's PDF?")) return;
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", { pdfPath: null });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove the PDF");
    }
  }

  async function clearText() {
    if (!confirm("Clear this lesson's written text?")) return;
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", { textContent: null });
      setText("");
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't clear the text");
    }
  }

  // NOTE: editing and non-editing share ONE return below. Previously, opening
  // the pencil replaced this whole row with a title/description/text form
  // ONLY — the video/PDF/text slot pills disappeared entirely, so a leader
  // editing a lesson couldn't see (or touch) its video/PDF, and an empty
  // lesson lost its "Needs content" cue until they hit Cancel. The slot pill
  // row is now ALWAYS rendered; `editing` only toggles the title input and
  // the description/text fields + Save/Cancel underneath it.
  return (
    <li className="space-y-2 rounded-lg surface-secondary p-3">
      {/* flex-wrap (not a single fixed row): at narrow widths the title,
          badge, and action icons can each take their own line instead of
          crushing the title down to a handful of characters via `truncate`. */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {editing ? (
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Lesson title"
              className="min-w-0 flex-1 rounded-md border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed focus:outline-none"
            />
          ) : (
            <button
              onClick={() => setEditing(true)}
              className="min-w-0 break-words text-left text-sm text-themed hover:underline"
              title="Edit lesson"
            >
              {lesson.title}
            </button>
          )}
          {lesson.isEmpty && (
            <span className="shrink-0 rounded-full border border-themed px-2 py-0.5 text-[11px] font-medium text-themed">
              Needs content
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!editing && (
            <button
              onClick={() => setEditing(true)}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-themed-muted hover:text-themed"
              aria-label="Edit lesson"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            onClick={async () => {
              if (!confirm("Delete this lesson?")) return;
              await api(`/api/community/courses/lessons/${lesson.id}`, "DELETE");
              onChange();
            }}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-red-400/70 hover:text-red-400"
            aria-label="Delete lesson"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-md bg-red-500/10 px-2.5 py-1.5 text-xs text-red-400">
          {error}
        </p>
      )}

      {editing && (
        <>
          <textarea
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Description (shown to members with the lesson)"
            rows={2}
            className="w-full rounded-md border border-themed bg-transparent px-2.5 py-1.5 text-xs text-themed placeholder:text-themed-dim focus:outline-none"
          />
          {/* Text is always editable now — it is one of three independent
              slots, not exclusive with video/PDF. */}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Written lesson content (shown to members alongside any video/PDF)…"
            rows={8}
            className="w-full rounded-md border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none"
          />
        </>
      )}

      {/* Three independent content slots — a lesson may carry any combination
          of video, PDF, and text; each is filled, replaced, and removed on
          its own (never a mutually-exclusive switch). ALWAYS visible, even
          while editing title/description/text (see note above). */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center gap-1.5 rounded-lg surface-card px-2 py-1 text-[11px]">
          <span className="font-medium text-themed-muted">{lesson.hasVideo ? "Video ✓" : "No video"}</span>
          <label className="inline-flex cursor-pointer items-center gap-1 text-themed-muted hover:text-themed">
            {uploadingVideo ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {lesson.hasVideo ? "Replace" : "Upload"}
            <input
              type="file"
              accept="video/*"
              className="hidden"
              disabled={uploadingVideo}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void uploadFile(f, "video");
              }}
            />
          </label>
          {lesson.hasVideo && (
            <button
              onClick={() => void removeVideo()}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-red-400/70 hover:text-red-400 focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40"
              aria-label="Remove video"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="inline-flex items-center gap-1.5 rounded-lg surface-card px-2 py-1 text-[11px]">
          <span className="font-medium text-themed-muted">{lesson.hasPdf ? "PDF ✓" : "No PDF"}</span>
          <label className="inline-flex cursor-pointer items-center gap-1 text-themed-muted hover:text-themed">
            {uploadingPdf ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {lesson.hasPdf ? "Replace" : "Upload"}
            <input
              type="file"
              accept="application/pdf"
              className="hidden"
              disabled={uploadingPdf}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void uploadFile(f, "pdf");
              }}
            />
          </label>
          {lesson.hasPdf && (
            <button
              onClick={() => void removePdf()}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-red-400/70 hover:text-red-400 focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40"
              aria-label="Remove PDF"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="inline-flex items-center gap-1.5 rounded-lg surface-card px-2 py-1 text-[11px]">
          <span className="font-medium text-themed-muted">{lesson.hasText ? "Text ✓" : "No text"}</span>
          <button
            onClick={() => setEditing(true)}
            className="inline-flex items-center gap-1 text-themed-muted hover:text-themed"
          >
            <Pencil className="h-3 w-3" /> {lesson.hasText ? "Edit" : "Write"}
          </button>
          {lesson.hasText && (
            <button
              onClick={() => void clearText()}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-red-400/70 hover:text-red-400 focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40"
              aria-label="Clear text"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {editing && (
        <div className="flex gap-2">
          <button onClick={() => void save()} className="rounded-md bg-[var(--color-primary)] px-3 py-1 text-xs font-medium text-[var(--color-primary-foreground)] hover:opacity-90">
            Save
          </button>
          <button
            onClick={cancelEdit}
            className="rounded-md surface-card px-3 py-1 text-xs text-themed-muted hover:text-themed"
          >
            Cancel
          </button>
        </div>
      )}

      <div className="border-t border-themed pt-2">
        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-themed-dim">
          Library resources
        </p>
        <OrgResourcePicker
          resources={catalog}
          selectedIds={orgResourceIds}
          onChange={(ids) => void saveOrgResources(ids)}
          disabled={savingResources}
        />
      </div>
    </li>
  );
}

/** Read a video file's duration in the browser (best-effort). */
function readDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const el = document.createElement("video");
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(el.src);
      resolve(Math.round(el.duration));
    };
    el.onerror = () => reject(new Error("metadata"));
    el.src = URL.createObjectURL(file);
  });
}
