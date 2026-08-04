"use client";

/**
 * Post comment thread (Ripple V2.1 · Signal · Grid · Klein).
 *
 * V2.1: flat `surface-card` frame instead of shadcn's shadowed Card, the
 * shared `Avatar` primitive instead of a twelfth local `getInitials` +
 * blue-tinted circle, `glass-input` for the composer, and names/timestamps in
 * the mono data voice.
 */
import { useEffect, useState, useCallback } from "react";
import { Button } from "@/components/ui/Button";
import { Avatar } from "@/components/ui/Avatar";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { MessageCircle, Send } from "lucide-react";
import { timeAgo } from "@/lib/relative-time";

interface CommentAuthor {
  readonly id: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly image: string | null;
}

interface Comment {
  readonly id: string;
  readonly body: string;
  readonly createdAt: string;
  readonly author: CommentAuthor;
}

interface PostCommentThreadProps {
  scheduledPostId: string;
}

export function PostCommentThread({ scheduledPostId }: PostCommentThreadProps) {
  const [comments, setComments] = useState<readonly Comment[]>([]);
  const [loading, setLoading] = useState(true);
  const [newComment, setNewComment] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const fetchComments = useCallback(async () => {
    try {
      const res = await fetch(`/api/posts/${scheduledPostId}/comments`);
      if (res.ok) {
        const data = await res.json();
        setComments(data);
      }
    } catch {
      // Silently fail
    } finally {
      setLoading(false);
    }
  }, [scheduledPostId]);

  useEffect(() => {
    fetchComments();
  }, [fetchComments]);

  const handleSubmit = async () => {
    const body = newComment.trim();
    if (!body || submitting) return;

    setSubmitting(true);
    try {
      const res = await fetch(`/api/posts/${scheduledPostId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      });
      if (res.ok) {
        setNewComment("");
        await fetchComments();
      }
    } catch {
      // Silently fail
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const heading = (
    <h2 className="mb-4 flex items-center gap-2 text-heading-3 text-themed">
      <MessageCircle className="h-4 w-4 shrink-0 text-themed-dim" />
      Comments
      {comments.length > 0 && (
        <span className="font-mono text-mono-data tabular-nums text-themed-dim">
          {comments.length}
        </span>
      )}
    </h2>
  );

  if (loading) {
    return (
      <section className="surface-card p-5">
        {heading}
        <div className="flex items-center justify-center py-6">
          <RippleLoader variant="inline" />
        </div>
      </section>
    );
  }

  return (
    <section className="surface-card p-5">
      {heading}

      {/* Comment list */}
      {comments.length > 0 && (
        <div className="mb-4 space-y-3">
          {comments.map((comment) => (
            <div key={comment.id} className="flex items-start gap-3">
              <Avatar
                size={32}
                src={comment.author.image}
                name={comment.author.name}
                fallback={comment.author.email}
              />
              {/* Message plate */}
              <div className="min-w-0 flex-1">
                <div className="surface-secondary border border-[var(--hairline)] px-3.5 py-2.5">
                  <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                    <span className="text-body-sm font-medium text-themed">
                      {comment.author.name ?? comment.author.email}
                    </span>
                    <span className="font-mono text-micro uppercase text-themed-dim">
                      {timeAgo(comment.createdAt)}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-body text-themed-muted">
                    {comment.body}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* New comment input */}
      <div className="flex items-end gap-2">
        <textarea
          value={newComment}
          onChange={(e) => setNewComment(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Write a comment..."
          rows={1}
          className="glass-input flex-1 resize-none px-3.5 py-2.5 text-body focus:outline-none"
          style={{ fieldSizing: "content" } as React.CSSProperties}
        />
        <Button
          size="sm"
          variant="primary"
          onClick={handleSubmit}
          isLoading={submitting}
          disabled={!newComment.trim()}
          aria-label="Post comment"
        >
          <Send className="h-3.5 w-3.5" />
        </Button>
      </div>
    </section>
  );
}
