"use client";

import { useEffect, useState, useCallback } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/shadcn/card";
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

  function getInitials(author: CommentAuthor): string {
    const name = author.name ?? author.email ?? "?";
    return name
      .split(" ")
      .slice(0, 2)
      .map((s) => s[0])
      .join("")
      .toUpperCase();
  }

  if (loading) {
    return (
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-3">
          <MessageCircle className="w-4 h-4 text-themed-dim" />
          <h3 className="text-sm font-semibold text-themed">Comments</h3>
        </div>
        <div className="flex items-center justify-center py-6">
          <RippleLoader variant="inline" />
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-5">
      <div className="flex items-center gap-2 mb-4">
        <MessageCircle className="w-4 h-4 text-themed-dim" />
        <h3 className="text-sm font-semibold text-themed">
          Comments {comments.length > 0 && `(${comments.length})`}
        </h3>
      </div>

      {/* Comment list */}
      {comments.length > 0 && (
        <div className="space-y-3 mb-4">
          {comments.map((comment) => (
            <div key={comment.id} className="flex items-start gap-3">
              {/* Avatar */}
              {comment.author.image ? (
                <img
                  src={comment.author.image}
                  alt={comment.author.name ?? ""}
                  className="w-8 h-8 rounded-full shrink-0 object-cover"
                />
              ) : (
                <div className="w-8 h-8 rounded-full shrink-0 bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--link)] flex items-center justify-center text-xs font-semibold">
                  {getInitials(comment.author)}
                </div>
              )}
              {/* Message bubble */}
              <div className="flex-1 min-w-0">
                <div className="rounded-xl surface-secondary border border-themed px-3.5 py-2.5">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-xs font-medium text-themed">
                      {comment.author.name ?? comment.author.email}
                    </span>
                    <span className="text-[10px] text-themed-dim">
                      {timeAgo(comment.createdAt)}
                    </span>
                  </div>
                  <p className="text-sm text-themed-muted leading-relaxed whitespace-pre-wrap">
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
          className="flex-1 px-3.5 py-2.5 rounded-xl bg-[var(--surface-secondary)] border border-themed text-themed text-sm placeholder:text-themed-dim focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] resize-none"
          style={{ fieldSizing: "content" } as React.CSSProperties}
        />
        <Button
          size="sm"
          variant="primary"
          onClick={handleSubmit}
          isLoading={submitting}
          disabled={!newComment.trim()}
        >
          <Send className="w-3.5 h-3.5" />
        </Button>
      </div>
    </Card>
  );
}
