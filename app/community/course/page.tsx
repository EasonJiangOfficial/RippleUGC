"use client";

/**
 * Community leader Course builder. Create courses → modules → video lessons,
 * publish, and upload lesson videos (signed Supabase upload, then PATCH the
 * lesson with the returned path + duration). Editorial/flat styling.
 * Backed by /api/community/courses/* (phase 1).
 */
import { useCallback, useEffect, useState } from "react";
import { GraduationCap, Plus, Trash2, Upload, Loader2, Eye, EyeOff, Pencil } from "lucide-react";

type LessonContentType = "VIDEO" | "PDF" | "TEXT";
interface Lesson {
  id: string;
  title: string;
  description: string | null;
  contentType: LessonContentType;
  videoPath: string | null;
  pdfPath: string | null;
  textContent: string | null;
  durationSec: number | null;
  sortOrder: number;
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
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? "Request failed");
  return res.json();
}

export default function CourseBuilderPage() {
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [newCourse, setNewCourse] = useState("");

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
          <CourseCard key={course.id} course={course} onChange={reload} />
        ))}
      </div>
    </div>
  );
}

function CourseCard({ course, onChange }: { course: Course; onChange: () => void }) {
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
          <ModuleBlock key={m.id} module={m} onChange={onChange} />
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

function ModuleBlock({ module: mod, onChange }: { module: CourseModule; onChange: () => void }) {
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
          className="shrink-0 rounded p-1 text-red-400/60 hover:text-red-400"
          aria-label="Delete section"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <ul className="mt-3 space-y-2">
        {mod.lessons.map((l) => (
          <LessonRow key={l.id} lesson={l} onChange={onChange} />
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

const LESSON_TYPES: { key: LessonContentType; label: string }[] = [
  { key: "VIDEO", label: "Video" },
  { key: "PDF", label: "PDF" },
  { key: "TEXT", label: "Text" },
];

function LessonRow({ lesson, onChange }: { lesson: Lesson; onChange: () => void }) {
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(lesson.title);
  const [desc, setDesc] = useState(lesson.description ?? "");
  const [text, setText] = useState(lesson.textContent ?? "");

  async function save() {
    await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
      title: title.trim() || lesson.title,
      description: desc.trim() || null,
      ...(lesson.contentType === "TEXT"
        ? { textContent: text.trim() || null }
        : {}),
    });
    setEditing(false);
    onChange();
  }

  async function setType(ct: LessonContentType) {
    if (ct === lesson.contentType) return;
    await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
      contentType: ct,
    });
    onChange();
  }

  // Upload a video or PDF: signed PUT to Supabase, then PATCH the matching path.
  async function uploadFile(file: File, kind: "video" | "pdf") {
    setUploading(true);
    try {
      const ext = file.name.split(".").pop()?.toLowerCase();
      const fallbackType = kind === "pdf" ? "application/pdf" : "video/mp4";
      const { uploadUrl, path } = await api(
        `/api/community/courses/lessons/${lesson.id}/upload-url`,
        "POST",
        { contentType: file.type || fallbackType, ext },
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
          contentType: "VIDEO",
          videoPath: path,
          durationSec,
        });
      } else {
        await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
          contentType: "PDF",
          pdfPath: path,
        });
      }
      onChange();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  if (editing) {
    return (
      <li className="space-y-2 rounded-lg surface-secondary p-3">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Lesson title"
          className="w-full rounded-md border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed focus:outline-none"
        />
        <textarea
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          placeholder="Description (shown to members with the lesson)"
          rows={2}
          className="w-full rounded-md border border-themed bg-transparent px-2.5 py-1.5 text-xs text-themed placeholder:text-themed-dim focus:outline-none"
        />
        {lesson.contentType === "TEXT" && (
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Written lesson content (members read this in place of a video)…"
            rows={8}
            className="w-full rounded-md border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none"
          />
        )}
        <div className="flex gap-2">
          <button onClick={() => void save()} className="rounded-md bg-[var(--color-primary)] px-3 py-1 text-xs font-medium text-[var(--color-primary-foreground)] hover:opacity-90">
            Save
          </button>
          <button
            onClick={() => {
              setEditing(false);
              setTitle(lesson.title);
              setDesc(lesson.description ?? "");
              setText(lesson.textContent ?? "");
            }}
            className="rounded-md surface-card px-3 py-1 text-xs text-themed-muted hover:text-themed"
          >
            Cancel
          </button>
        </div>
      </li>
    );
  }

  const status =
    lesson.contentType === "VIDEO"
      ? lesson.videoPath
        ? "Video ✓"
        : "No video"
      : lesson.contentType === "PDF"
        ? lesson.pdfPath
          ? "PDF ✓"
          : "No PDF"
        : lesson.textContent
          ? "Text ✓"
          : "No text";

  return (
    <li className="space-y-2 rounded-lg surface-secondary px-3 py-2">
      <div className="flex items-center justify-between gap-3">
        <button
          onClick={() => setEditing(true)}
          className="truncate text-left text-sm text-themed hover:underline"
          title="Edit lesson"
        >
          {lesson.title}
        </button>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs text-themed-dim">{status}</span>
          {lesson.contentType === "VIDEO" && (
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg surface-card px-2.5 py-1 text-xs text-themed-muted hover:text-themed">
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {lesson.videoPath ? "Replace" : "Upload"}
              <input
                type="file"
                accept="video/*"
                className="hidden"
                disabled={uploading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadFile(f, "video");
                }}
              />
            </label>
          )}
          {lesson.contentType === "PDF" && (
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg surface-card px-2.5 py-1 text-xs text-themed-muted hover:text-themed">
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {lesson.pdfPath ? "Replace" : "Upload"}
              <input
                type="file"
                accept="application/pdf"
                className="hidden"
                disabled={uploading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadFile(f, "pdf");
                }}
              />
            </label>
          )}
          {lesson.contentType === "TEXT" && (
            <button
              onClick={() => setEditing(true)}
              className="inline-flex items-center gap-1 rounded-lg surface-card px-2.5 py-1 text-xs text-themed-muted hover:text-themed"
            >
              <Pencil className="h-3.5 w-3.5" /> Write
            </button>
          )}
          <button
            onClick={() => setEditing(true)}
            className="rounded p-1 text-themed-dim hover:text-themed"
            aria-label="Edit lesson"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={async () => {
              if (!confirm("Delete this lesson?")) return;
              await api(`/api/community/courses/lessons/${lesson.id}`, "DELETE");
              onChange();
            }}
            className="rounded p-1 text-red-400/60 hover:text-red-400"
            aria-label="Delete lesson"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {/* Content-type segmented control */}
      <div className="inline-flex rounded-lg border border-themed p-0.5">
        {LESSON_TYPES.map((t) => (
          <button
            key={t.key}
            onClick={() => void setType(t.key)}
            className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium transition ${
              lesson.contentType === t.key
                ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                : "text-themed-dim hover:text-themed"
            }`}
          >
            {t.label}
          </button>
        ))}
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
