import {
  AudioLines, BookOpen, Bot, Boxes, ChartColumn, Database, FileSignature, FileText, Gauge, Headset, KanbanSquare,
  ListChecks, MessageCircle, Newspaper, PhoneCall, PhoneOutgoing, ScanSearch, Send, Star, Store, Target, Workflow,
  type LucideIcon,
} from "lucide-react";

/** Иконка решения или линейки по id. Нового решения в списке нет — будет общая иконка. */
const ICONS: Record<string, LucideIcon> = {
  sales: KanbanSquare,
  team: ListChecks,
  ads: Target,
  analytics: ChartColumn,
  content: Newspaper,
  reputation: Star,
  audio: AudioLines,
  "crm-attribution": KanbanSquare,
  "ai-seller": MessageCircle,
  "ai-voice-sales": PhoneOutgoing,
  "sales-ai-audit": AudioLines,
  "sales-call-audit": PhoneCall,
  "ai-reputation": Star,
  "kp-generator": FileText,
  "team-telegram-tracker": ListChecks,
  "executive-team-pro": Bot,
  "ai-audio-analysis": AudioLines,
  "ads-control": Target,
  autopost: Send,
  "autoposting": Send,
  "meta-capi-analytics": ChartColumn,
  "corporate-ai-workspace": ScanSearch,
  "business-automation-hub": Workflow,
  "custom-marketplace": Store,
  "omnichannel-support-desk": Headset,
  "bi-owner-dashboard": Gauge,
  "smart-document-archive": FileSignature,
  "corporate-wiki-portal": BookOpen,
  "erp-operations-contour": Boxes,
  "1c-integration": Database,
  "ai-content-factory": Newspaper,
};

export default function CatalogIcon({ id, size = 21 }: { id: string; size?: number }) {
  const Icon = ICONS[id] ?? Boxes;
  return <Icon size={size} strokeWidth={1.7} aria-hidden="true" />;
}
