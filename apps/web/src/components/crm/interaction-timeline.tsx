"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Phone,
  Calendar,
  Mail,
  FileText,
  CheckSquare,
  AlertCircle,
  MessageSquare,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/shared/empty-state";
import { getContactInteractions } from "@/lib/api/interactions";
import { ApiClientError } from "@/lib/api/shared";

interface TimelineAuthor {
  name: string;
}

interface TimelineItem {
  id: string;
  type: string;
  direction?: string | null;
  subject?: string | null;
  content?: string | null;
  scheduledAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  author?: TimelineAuthor | null;
}

const typeConfig: Record<
  string,
  { icon: React.ComponentType<{ className?: string }>; label: string; variant: "default" | "secondary" | "outline" | "ghost" }
> = {
  call: { icon: Phone, label: "Звонок", variant: "default" },
  meeting: { icon: Calendar, label: "Встреча", variant: "secondary" },
  email: { icon: Mail, label: "Письмо", variant: "outline" },
  note: { icon: FileText, label: "Заметка", variant: "ghost" },
  task: { icon: CheckSquare, label: "Задача", variant: "outline" },
};

const defaultTypeConfig = {
  icon: MessageSquare,
  label: "Взаимодействие",
  variant: "outline" as const,
};

function formatDate(dateStr: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(dateStr));
}

function contentPreview(content: string | null | undefined, maxLen = 120): string | null {
  if (!content) return null;
  if (content.length <= maxLen) return content;
  return content.slice(0, maxLen) + "…";
}

interface InteractionTimelineProps {
  contactId: string;
}

export function InteractionTimeline({ contactId }: InteractionTimelineProps) {
  const [items, setItems] = useState<TimelineItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchTimeline = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await getContactInteractions(contactId);
      setItems(response.data as unknown as TimelineItem[]);
    } catch (err) {
      const message =
        err instanceof ApiClientError ? err.message : "Не удалось загрузить взаимодействия";
      console.error("InteractionTimeline fetch error:", err);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [contactId]);

  useEffect(() => {
    fetchTimeline();
  }, [fetchTimeline]);

  if (loading) {
    return (
      <div className="flex flex-col gap-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="flex items-start gap-3 rounded-xl border bg-card p-3"
          >
            <Skeleton className="size-6 shrink-0 rounded-md" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center gap-3 py-12">
        <div className="flex items-center gap-2 text-destructive">
          <AlertCircle className="size-4" />
          <span className="text-sm">{error}</span>
        </div>
        <Button variant="outline" size="sm" onClick={fetchTimeline}>
          Повторить
        </Button>
      </div>
    );
  }

  if (!items || items.length === 0) {
    return (
      <EmptyState
        icon={MessageSquare}
        title="Взаимодействий пока нет"
        description="Звонки, встречи, письма и заметки по контакту появятся здесь."
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {items.map((item) => {
        const config = typeConfig[item.type] ?? defaultTypeConfig;
        const Icon = config.icon;
        return (
          <Card key={item.id} size="sm">
            <CardContent>
              <div className="flex items-start gap-3">
                <Badge variant={config.variant} className="mt-0.5 shrink-0 gap-1">
                  <Icon className="size-3" />
                  {config.label}
                </Badge>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground">
                    <span>{formatDate(item.createdAt)}</span>
                    {item.author && <span>— {item.author.name}</span>}
                  </div>
                  {item.subject && (
                    <p className="mt-0.5 break-words text-sm font-medium">
                      {item.subject}
                    </p>
                  )}
                  {item.content && (
                    <details className="mt-1 text-sm text-muted-foreground"><summary className="cursor-pointer break-words">{contentPreview(item.content)}</summary><p className="mt-2 whitespace-pre-wrap break-words">{item.content}</p></details>
                  )}
                  {item.direction && (
                    <span className="mt-1 inline-block text-xs text-muted-foreground capitalize">
                      {item.direction === "inbound" ? "Входящее" : item.direction === "outbound" ? "Исходящее" : item.direction}
                    </span>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
