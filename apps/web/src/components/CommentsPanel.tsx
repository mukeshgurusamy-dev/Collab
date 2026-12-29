import { useMemo, useState } from 'react';
import {
  AtSign,
  CheckCircle2,
  CornerDownRight,
  MinusSquare,
  PlusSquare,
  ThumbsUp,
  X,
} from 'lucide-react';
import type { RoomDocument, RoomParticipant, RoomQuestion, RoomReply } from '../store/useRoomStore';
import AttachmentPreview from './AttachmentPreview';
import RichMathText from './RichMathText';

interface CommentsPanelProps {
  roomId: string;
  questions: RoomQuestion[];
  replies: RoomReply[];
  participants: RoomParticipant[];
  documents: RoomDocument[];
  isCreator: boolean;
  darkMode: boolean;
  qaFilter: 'unanswered' | 'supported' | 'mine';
  onChangeFilter: (f: 'unanswered' | 'supported' | 'mine') => void;
  flagCounts: Record<string, number>;
  onResetFlags: (questionId: string) => void;
  onSupport: (questionId: string) => void;
  onResolve: (questionId: string) => void;
  onFlag: (questionId: string) => void;
  onMuteAuthor: (questionId: string) => void;
  onJumpToVideoTimestamp?: (docId: string, seconds: number) => void;
  onPostReply: (payload: {
    questionId: string;
    parentReplyId: string | null;
    body: string;
    attachmentR2Key: string | null;
  }) => void;
  replyAttachmentKey: string | null;
  onUploadReplyAttachment: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onClearReplyAttachment: () => void;
  // Composer props
  questionBody: string;
  onChangeQuestionBody: (val: string) => void;
  isAnonymous: boolean;
  onChangeAnonymous: (val: boolean) => void;
  pendingPin: { x: number; y: number } | null;
  pendingVideoTs: number | null;
  pendingAttachmentKey: string | null;
  onUploadQuestionAttachment: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSubmitComment: (e: React.FormEvent) => void;
  myNoteText: string;
}

interface ReplyTreeNode {
  reply: RoomReply;
  children: ReplyTreeNode[];
}

function buildReplyTree(replies: RoomReply[]): ReplyTreeNode[] {
  const byId = new Map<string, ReplyTreeNode>();
  for (const r of replies) {
    byId.set(r.id, { reply: r, children: [] });
  }
  const roots: ReplyTreeNode[] = [];
  for (const r of replies) {
    const node = byId.get(r.id)!;
    const parentId = r.parent_reply_id ?? null;
    if (parentId && byId.has(parentId)) {
      byId.get(parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

function MentionHighlightedBody({
  text,
  participantNames,
}: {
  text: string;
  participantNames: string[];
}) {
  // Highlight @Name tokens cleanly while keeping math/markdown via RichMathText
  const escaped = participantNames
    .filter((n) => n.trim().length > 0)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  const pattern =
    escaped.length > 0
      ? new RegExp(`(@(?:${escaped.join('|')}|[A-Za-z0-9_.-]+))`, 'gi')
      : /(@[A-Za-z0-9_.-]+)/g;

  const parts = text.split(pattern);
  return (
    <>
      {parts.map((part, idx) =>
        part.startsWith('@') && part.length > 1 ? (
          <span
            key={idx}
            className="mx-0.5 inline-block rounded bg-[#EFF6FF] px-1.5 py-0.2 font-semibold text-[#2563EB] dark:bg-blue-950/60 dark:text-blue-300"
          >
            {part}
          </span>
        ) : (
          <RichMathText key={idx} text={part} />
        )
      )}
    </>
  );
}

function getMentionQuery(text: string): string | null {
  const match = text.match(/(?:^|\s)@([^\s@]{0,24})$/);
  return match ? match[1] : null;
}

function applyMention(text: string, displayName: string): string {
  return text.replace(/(^|\s)@([^\s@]{0,24})$/, `$1@${displayName} `);
}

function avatarInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const parts = trimmed.split(/\s+/);
  return parts.length > 1
    ? `${parts[0][0]}${parts[1][0]}`.toUpperCase()
    : trimmed.slice(0, 2).toUpperCase();
}

export default function CommentsPanel({
  roomId,
  questions,
  replies,
  participants,
  documents,
  isCreator,
  darkMode,
  qaFilter,
  onChangeFilter,
  flagCounts,
  onResetFlags,
  onSupport,
  onResolve,
  onFlag,
  onMuteAuthor,
  onJumpToVideoTimestamp,
  onPostReply,
  replyAttachmentKey,
  onUploadReplyAttachment,
  onClearReplyAttachment,
  questionBody,
  onChangeQuestionBody,
  isAnonymous,
  onChangeAnonymous,
  pendingPin,
  pendingVideoTs,
  pendingAttachmentKey,
  onUploadQuestionAttachment,
  onSubmitComment,
  myNoteText,
}: CommentsPanelProps) {
  const [activeReplyTarget, setActiveReplyTarget] = useState<{
    questionId: string;
    parentReplyId: string | null;
    replyToName: string;
  } | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(() => new Set());
  const [showTagPickerFor, setShowTagPickerFor] = useState<'main' | 'reply' | null>(null);

  const admittedMembers = useMemo(
    () => participants.filter((p) => p.status === 'admitted'),
    [participants]
  );
  const participantNames = useMemo(
    () => admittedMembers.map((p) => p.display_name),
    [admittedMembers]
  );
  const docTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of documents) map.set(d.id, d.kind === 'whiteboard' ? 'Whiteboard' : d.title);
    return map;
  }, [documents]);

  const mainMentionQuery = getMentionQuery(questionBody);
  const replyMentionQuery = getMentionQuery(replyBody);

  const filterMembers = (query: string | null) => {
    if (query === null) return admittedMembers;
    const q = query.toLowerCase();
    return admittedMembers.filter((m) => m.display_name.toLowerCase().includes(q));
  };

  const toggleCollapse = (id: string) => {
    setCollapsedNodes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openReplyBox = (questionId: string, parentReplyId: string | null, replyToName: string) => {
    setActiveReplyTarget((prev) => {
      if (prev && prev.questionId === questionId && prev.parentReplyId === parentReplyId) {
        return null;
      }
      return { questionId, parentReplyId, replyToName };
    });
    setReplyBody(replyToName && replyToName !== 'Anonymous' ? `@${replyToName} ` : '');
  };

  const renderReplyNode = (
    node: ReplyTreeNode,
    questionId: string,
    parentAuthor: string,
    depth: number
  ) => {
    const { reply, children } = node;
    const isCollapsed = collapsedNodes.has(reply.id);
    const isReplyingHere =
      activeReplyTarget?.questionId === questionId &&
      activeReplyTarget?.parentReplyId === reply.id;
    const indentClass = depth > 0 && depth <= 4 ? 'ml-3.5 pl-3' : depth > 4 ? 'ml-1 pl-2' : 'pl-3';

    return (
      <div key={reply.id} className={`relative mt-2 ${indentClass}`}>
        {/* Visual Thread Map Connector: Vertical rail + curved elbow showing who replied to whom */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute left-0 top-0 bottom-0 w-0.5 rounded-full transition-colors ${
            darkMode ? 'bg-zinc-700 hover:bg-blue-400' : 'bg-[#D6D3CB] hover:bg-[#2563EB]'
          }`}
        />
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute left-0 top-2.5 h-2.5 w-2.5 rounded-bl-md border-b-2 border-l-2 ${
            darkMode ? 'border-zinc-700' : 'border-[#D6D3CB]'
          }`}
        />

        <div
          className={`rounded-lg border p-2 text-xs ${
            darkMode
              ? 'border-zinc-800 bg-[#1B1B20] text-zinc-200'
              : 'border-[#E2DFD7] bg-white text-[#18181B]'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#2563EB]/15 text-[9px] font-bold text-[#2563EB]">
                {avatarInitials(reply.author_display)}
              </span>
              <span className="truncate font-semibold">{reply.author_display}</span>
              <span
                className={`inline-flex items-center gap-0.5 rounded px-1 py-0.2 text-[10px] ${
                  darkMode ? 'bg-zinc-800 text-zinc-400' : 'bg-[#F1EFEA] text-[#52525B]'
                }`}
              >
                <CornerDownRight className="h-2.5 w-2.5" />
                {parentAuthor}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {children.length > 0 && (
                <button
                  type="button"
                  onClick={() => toggleCollapse(reply.id)}
                  title={isCollapsed ? 'Expand replies' : 'Collapse branch'}
                  className="cursor-pointer opacity-60 hover:opacity-100"
                >
                  {isCollapsed ? (
                    <PlusSquare className="h-3.5 w-3.5" />
                  ) : (
                    <MinusSquare className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => openReplyBox(questionId, reply.id, reply.author_display)}
                className="cursor-pointer text-[11px] font-medium text-[#2563EB] hover:underline"
              >
                Reply
              </button>
            </div>
          </div>

          {!isCollapsed && (
            <>
              <div className="mt-1 leading-relaxed">
                <MentionHighlightedBody text={reply.body} participantNames={participantNames} />
              </div>
              {reply.attachment_r2_key && (
                <AttachmentPreview roomId={roomId} r2Key={reply.attachment_r2_key} />
              )}
            </>
          )}
          {isCollapsed && (
            <p className="mt-1 text-[10px] italic opacity-65">
              Collapsed ({children.length} nested {children.length === 1 ? 'reply' : 'replies'})
            </p>
          )}
        </div>

        {/* Inline Reply Box attached to this specific reply */}
        {isReplyingHere && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!replyBody.trim() && !replyAttachmentKey) return;
              onPostReply({
                questionId,
                parentReplyId: reply.id,
                body: replyBody.trim() || 'Attached file',
                attachmentR2Key: replyAttachmentKey,
              });
              setReplyBody('');
              onClearReplyAttachment();
              setActiveReplyTarget(null);
            }}
            className="mt-1.5 space-y-1.5 pl-1"
          >
            <div className="flex items-center justify-between text-[10px] text-[#2563EB]">
              <span className="inline-flex items-center gap-1 font-medium">
                <CornerDownRight className="h-3 w-3" /> Replying to {reply.author_display}
              </span>
              <button
                type="button"
                onClick={() => setActiveReplyTarget(null)}
                className="cursor-pointer opacity-70 hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            {(replyMentionQuery !== null || showTagPickerFor === 'reply') && (
              <div
                className={`flex flex-wrap gap-1 rounded-lg border p-1.5 text-[11px] ${
                  darkMode ? 'border-zinc-700 bg-zinc-900' : 'border-[#E2DFD7] bg-white'
                }`}
              >
                {filterMembers(replyMentionQuery).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setReplyBody((prev) =>
                        replyMentionQuery !== null
                          ? applyMention(prev, m.display_name)
                          : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${m.display_name} `
                      );
                      setShowTagPickerFor(null);
                    }}
                    className="cursor-pointer rounded-full bg-[#EFF6FF] px-2 py-0.5 font-semibold text-[#2563EB] hover:bg-blue-100"
                  >
                    @{m.display_name}
                  </button>
                ))}
              </div>
            )}
            {replyAttachmentKey && (
              <p className="text-[11px] text-[#15803D]">File attached to reply</p>
            )}
            <div className="flex gap-1">
              <input
                autoFocus
                value={replyBody}
                onChange={(e) => setReplyBody(e.target.value)}
                placeholder={`Reply to ${reply.author_display}... (type @ to tag)`}
                className={`flex-1 rounded-md border px-2 py-1 text-xs ${
                  darkMode
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-100'
                    : 'border-[#E2DFD7] bg-white text-[#18181B]'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowTagPickerFor((v) => (v === 'reply' ? null : 'reply'))}
                title="Tag a person (@mention)"
                className={`cursor-pointer rounded-md border px-1.5 py-1 ${
                  darkMode ? 'border-zinc-700 hover:bg-zinc-800' : 'border-[#E2DFD7] hover:bg-[#F1EFEA]'
                }`}
              >
                <AtSign className="h-3.5 w-3.5 text-[#2563EB]" />
              </button>
              <label
                className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium ${
                  darkMode ? 'border-zinc-700 hover:bg-zinc-800' : 'border-[#E2DFD7] hover:bg-[#F1EFEA]'
                }`}
              >
                + File
                <input type="file" className="hidden" onChange={onUploadReplyAttachment} />
              </label>
              <button className="cursor-pointer rounded-md bg-[#2563EB] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#1D4ED8]">
                Send
              </button>
            </div>
          </form>
        )}

        {/* Nested Child Replies */}
        {!isCollapsed &&
          children.length > 0 &&
          children.map((child) => renderReplyNode(child, questionId, reply.author_display, depth + 1))}
      </div>
    );
  };

  return (
    <>
      <div className="mb-2 flex gap-1 text-[11px] font-medium">
        {(['unanswered', 'supported', 'mine'] as const).map((f) => (
          <button
            key={f}
            onClick={() => onChangeFilter(f)}
            className={`cursor-pointer rounded-md px-2 py-1 transition ${
              qaFilter === f
                ? 'bg-[#18181B] text-white dark:bg-zinc-100 dark:text-[#18181B]'
                : darkMode
                ? 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                : 'bg-[#F1EFEA] text-[#52525B] hover:text-[#18181B]'
            }`}
          >
            {f === 'unanswered' ? 'Open' : f === 'supported' ? 'All' : 'Mine'}
          </button>
        ))}
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto pr-1">
        {questions.length === 0 && (
          <p className="py-8 text-center text-xs opacity-60">
            No comments yet. Type <strong>@</strong> below to tag anyone or ask a question!
          </p>
        )}
        {questions.map((q) => {
          const qReplies = replies.filter((r) => r.question_id === q.id);
          const replyTree = buildReplyTree(qReplies);
          const flags = flagCounts[q.id] ?? 0;
          const authorName = q.is_anonymous ? 'Anonymous' : q.author_display;
          const docLabel = docTitleMap.get(q.doc_id) ?? 'Board';

          if (flags >= 3) {
            return (
              <div
                key={q.id}
                className="rounded-lg border border-[#E2DFD7] bg-[#F1EFEA] p-2.5 text-xs text-[#52525B]"
              >
                Comment collapsed by peer flags ({flags}).{' '}
                <button
                  onClick={() => onResetFlags(q.id)}
                  className="cursor-pointer underline text-[#18181B]"
                >
                  Reveal
                </button>
              </div>
            );
          }

          const isReplyingTop =
            activeReplyTarget?.questionId === q.id && activeReplyTarget?.parentReplyId === null;

          return (
            <div
              key={q.id}
              className={`rounded-xl border p-3 text-xs ${
                darkMode
                  ? 'border-zinc-800 bg-[#141417] text-zinc-100'
                  : 'border-[#E2DFD7] bg-[#F8F7F4] text-[#18181B]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#18181B] text-[10px] font-bold text-white dark:bg-zinc-100 dark:text-[#18181B]">
                    {avatarInitials(authorName)}
                  </span>
                  <div className="min-w-0">
                    <span className="block truncate font-semibold">{authorName}</span>
                    <span className="flex flex-wrap items-center gap-1.5 text-[10px] opacity-75">
                      <span className="truncate">
                        {docLabel}
                        {q.video_timestamp === null || q.video_timestamp === undefined
                          ? ` · p.${q.page}`
                          : ''}
                      </span>
                      {q.video_timestamp !== null && q.video_timestamp !== undefined && (
                        <button
                          type="button"
                          onClick={() => onJumpToVideoTimestamp?.(q.doc_id, q.video_timestamp!)}
                          title={`Jump to ${Math.floor(q.video_timestamp / 60)}:${String(
                            Math.floor(q.video_timestamp % 60)
                          ).padStart(2, '0')} in video`}
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded-full bg-[#2563EB]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#2563EB] hover:bg-[#2563EB] hover:text-white dark:bg-blue-500/20 dark:text-blue-300"
                        >
                          ▶ {Math.floor(q.video_timestamp / 60)}:
                          {String(Math.floor(q.video_timestamp % 60)).padStart(2, '0')}
                        </button>
                      )}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-[10px] opacity-70">
                  <button
                    onClick={() => onFlag(q.id)}
                    title="Flag spam"
                    className="cursor-pointer hover:text-[#B91C1C]"
                  >
                    Flag
                  </button>
                  {isCreator && (
                    <button
                      onClick={() => onMuteAuthor(q.id)}
                      title="Mute this author without unmasking identity"
                      className="cursor-pointer text-[#B91C1C] hover:underline"
                    >
                      Mute
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-2 text-xs leading-relaxed">
                <MentionHighlightedBody text={q.body} participantNames={participantNames} />
              </div>
              {q.attachment_r2_key && (
                <AttachmentPreview roomId={roomId} r2Key={q.attachment_r2_key} />
              )}

              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => onSupport(q.id)}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 ${
                    darkMode ? 'border-zinc-700 bg-zinc-900' : 'border-[#E2DFD7] bg-white'
                  }`}
                >
                  <ThumbsUp className="h-3 w-3" /> {q.supporter_count}
                </button>
                <button
                  onClick={() => openReplyBox(q.id, null, authorName)}
                  className="cursor-pointer font-semibold text-[#2563EB] hover:underline"
                >
                  Reply {qReplies.length > 0 ? `(${qReplies.length})` : ''}
                </button>
                {q.isMine && q.resolution_status !== 'understood' && (
                  <button
                    onClick={() => onResolve(q.id)}
                    className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#F0FDF4] px-2 py-0.5 font-medium text-[#15803D]"
                  >
                    <CheckCircle2 className="h-3 w-3" /> Resolved
                  </button>
                )}
              </div>

              {/* Threaded Reply Map */}
              {replyTree.length > 0 && (
                <div className="mt-2 pt-1">
                  {replyTree.map((node) => renderReplyNode(node, q.id, authorName, 0))}
                </div>
              )}

              {/* Top-Level Reply Box */}
              {isReplyingTop && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!replyBody.trim() && !replyAttachmentKey) return;
                    onPostReply({
                      questionId: q.id,
                      parentReplyId: null,
                      body: replyBody.trim() || 'Attached file',
                      attachmentR2Key: replyAttachmentKey,
                    });
                    setReplyBody('');
                    onClearReplyAttachment();
                    setActiveReplyTarget(null);
                  }}
                  className="mt-2 space-y-1.5 border-t border-current/10 pt-2"
                >
                  {(replyMentionQuery !== null || showTagPickerFor === 'reply') && (
                    <div
                      className={`flex flex-wrap gap-1 rounded-lg border p-1.5 text-[11px] ${
                        darkMode ? 'border-zinc-700 bg-zinc-900' : 'border-[#E2DFD7] bg-white'
                      }`}
                    >
                      {filterMembers(replyMentionQuery).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setReplyBody((prev) =>
                              replyMentionQuery !== null
                                ? applyMention(prev, m.display_name)
                                : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${m.display_name} `
                            );
                            setShowTagPickerFor(null);
                          }}
                          className="cursor-pointer rounded-full bg-[#EFF6FF] px-2 py-0.5 font-semibold text-[#2563EB] hover:bg-blue-100"
                        >
                          @{m.display_name}
                        </button>
                      ))}
                    </div>
                  )}
                  {replyAttachmentKey && (
                    <p className="text-[11px] text-[#15803D]">File attached to reply</p>
                  )}
                  <div className="flex gap-1">
                    <input
                      autoFocus
                      value={replyBody}
                      onChange={(e) => setReplyBody(e.target.value)}
                      placeholder={`Reply to ${authorName}... (type @ to tag)`}
                      className={`flex-1 rounded-md border px-2 py-1 text-xs ${
                        darkMode
                          ? 'border-zinc-700 bg-zinc-900 text-zinc-100'
                          : 'border-[#E2DFD7] bg-white text-[#18181B]'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowTagPickerFor((v) => (v === 'reply' ? null : 'reply'))}
                      title="Tag a person (@mention)"
                      className={`cursor-pointer rounded-md border px-1.5 py-1 ${
                        darkMode ? 'border-zinc-700 hover:bg-zinc-800' : 'border-[#E2DFD7] hover:bg-[#F1EFEA]'
                      }`}
                    >
                      <AtSign className="h-3.5 w-3.5 text-[#2563EB]" />
                    </button>
                    <label
                      className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium ${
                        darkMode ? 'border-zinc-700 hover:bg-zinc-800' : 'border-[#E2DFD7] hover:bg-[#F1EFEA]'
                      }`}
                    >
                      + File
                      <input type="file" className="hidden" onChange={onUploadReplyAttachment} />
                    </label>
                    <button className="cursor-pointer rounded-md bg-[#2563EB] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#1D4ED8]">
                      Send
                    </button>
                  </div>
                </form>
              )}
            </div>
          );
        })}
      </div>

      {/* New Comment Composer with @mention Autocomplete */}
      <form
        onSubmit={onSubmitComment}
        className={`mt-3 space-y-2 border-t pt-3 ${
          darkMode ? 'border-zinc-800' : 'border-[#E2DFD7]'
        }`}
      >
        {pendingPin && (
          <p className="text-[11px] text-[#2563EB]">
            Pinned to board ({Math.round(pendingPin.x * 100)}%, {Math.round(pendingPin.y * 100)}%)
          </p>
        )}
        {pendingVideoTs !== null && (
          <p className="text-[11px] text-[#2563EB]">
            Pinned to video ({Math.floor(pendingVideoTs / 60)}:{String(pendingVideoTs % 60).padStart(2, '0')})
          </p>
        )}
        {pendingAttachmentKey && (
          <p className="text-[11px] text-[#15803D]">File attachment ready</p>
        )}
        {(mainMentionQuery !== null || showTagPickerFor === 'main') && admittedMembers.length > 0 && (
          <div
            className={`flex flex-wrap items-center gap-1 rounded-lg border p-1.5 text-[11px] ${
              darkMode ? 'border-zinc-700 bg-zinc-900' : 'border-[#E2DFD7] bg-[#F8F7F4]'
            }`}
          >
            <span className="mr-1 text-[10px] font-semibold opacity-60">Tag:</span>
            {filterMembers(mainMentionQuery).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  onChangeQuestionBody(
                    mainMentionQuery !== null
                      ? applyMention(questionBody, m.display_name)
                      : `${questionBody}${questionBody && !questionBody.endsWith(' ') ? ' ' : ''}@${m.display_name} `
                  );
                  setShowTagPickerFor(null);
                }}
                className="cursor-pointer rounded-full bg-[#EFF6FF] px-2 py-0.5 font-semibold text-[#2563EB] hover:bg-blue-100"
              >
                @{m.display_name}
                <span className="ml-1 text-[9px] opacity-70">{m.role}</span>
              </button>
            ))}
          </div>
        )}
        <textarea
          rows={2}
          value={questionBody}
          onChange={(e) => onChangeQuestionBody(e.target.value)}
          placeholder="Write a comment or question... (type @ to tag someone)"
          className={`w-full rounded-lg border p-2 text-xs ${
            darkMode
              ? 'border-zinc-700 bg-zinc-900 text-zinc-100'
              : 'border-[#E2DFD7] bg-white text-[#18181B]'
          }`}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowTagPickerFor((v) => (v === 'main' ? null : 'main'))}
              title="Tag a person (@mention)"
              className={`inline-flex cursor-pointer items-center gap-0.5 rounded-md border px-2 py-0.5 text-[11px] font-medium text-[#2563EB] ${
                darkMode ? 'border-zinc-700 hover:bg-zinc-800' : 'border-[#E2DFD7] hover:bg-[#EFF6FF]'
              }`}
            >
              <AtSign className="h-3 w-3" /> Tag
            </button>
            <label className="flex cursor-pointer items-center gap-1 text-[11px] opacity-80">
              <input
                type="checkbox"
                checked={isAnonymous}
                onChange={(e) => onChangeAnonymous(e.target.checked)}
              />
              Anon
            </label>
            <label
              className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                darkMode ? 'border-zinc-700 hover:bg-zinc-800' : 'border-[#E2DFD7] hover:bg-[#F1EFEA]'
              }`}
            >
              + File
              <input type="file" className="hidden" onChange={onUploadQuestionAttachment} />
            </label>
            {myNoteText.trim() && (
              <button
                type="button"
                onClick={() =>
                  onChangeQuestionBody(
                    questionBody ? `${questionBody}\n\n[From Notes]: ${myNoteText}` : myNoteText
                  )
                }
                className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                  darkMode ? 'border-zinc-700 hover:bg-zinc-800' : 'border-[#E2DFD7] hover:bg-[#F1EFEA]'
                }`}
              >
                + Note
              </button>
            )}
          </div>
          <button
            type="submit"
            className="cursor-pointer rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
          >
            Post comment
          </button>
        </div>
      </form>
    </>
  );
}
