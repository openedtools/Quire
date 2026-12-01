'use client';

import { LineText } from './MeetingDetails/TranscriptEditing';
import { LiveWaveform } from './LiveWaveform';
import { NewMeetingButton } from '@/components/NewMeetingButton';
import { BRAND } from '@/lib/brand.generated';
import { useCallback, useRef, useReducer, startTransition, useEffect, useState, memo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useAutoScroll } from "@/hooks/useAutoScroll";
import { useTranscriptStreaming } from "@/hooks/useTranscriptStreaming";
import { ConfidenceIndicator } from "./ConfidenceIndicator";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { RecordingStatusBar } from "./RecordingStatusBar";
import { motion, AnimatePresence } from "framer-motion";
import { TranscriptSegmentData } from "@/types";
import { SpeakerChip } from "./Speakers/SpeakerChip";
import { onJumpToTime } from "@/lib/meetingEvents";
import { segmentAtTime } from "@/lib/ask";
import type { LivePreview } from '@/lib/livePreview';
import { continuedLabel, partAt, type MeetingPart } from '@/lib/continueRecording';

/** "Continued at 14:05" above the first line of a continued part (2026-12-01). */
function ContinuedDivider({ part }: { part: MeetingPart | null }) {
    if (!part) return null;
    const label = continuedLabel(part.started_at);
    return (
        <div role="separator" aria-label={label} className="flex items-center gap-3 my-3 text-xs text-ink-muted" data-testid="continued-divider">
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
            <span>{label}</span>
            <span className="h-px flex-1 bg-line" aria-hidden="true" />
        </div>
    );
}

export interface VirtualizedTranscriptViewProps {
    /** Transcript segments to display */
    segments: TranscriptSegmentData[];
    /** Whether recording is in progress */
    isRecording?: boolean;
    /** Whether recording is paused */
    isPaused?: boolean;
    /** Whether processing/finalizing transcription */
    isProcessing?: boolean;
    /** Whether stopping */
    isStopping?: boolean;
    /** Enable streaming effect for latest segment */
    enableStreaming?: boolean;
    /** Words as they are spoken (plan PP6), shown after the last line until the final text arrives */
    livePreview?: LivePreview | null;
    /** Continued parts of the meeting: a divider shows where each starts (2026-12-01) */
    parts?: MeetingPart[];
    /** Show confidence indicators */
    showConfidence?: boolean;
    /** Completely disable auto-scroll behavior (for meeting details page) */
    disableAutoScroll?: boolean;

    // Pagination props (infinite scroll)
    hasMore?: boolean;
    isLoadingMore?: boolean;
    totalCount?: number;
    loadedCount?: number;
    onLoadMore?: () => void;
}

// Threshold for enabling virtualization (below this, use simple rendering)
const VIRTUALIZATION_THRESHOLD = 10;

// Helper function to format seconds as recording-relative time [MM:SS]
function formatRecordingTime(seconds: number | undefined): string {
    if (seconds === undefined) return '[--:--]';

    const totalSeconds = Math.floor(seconds);
    const minutes = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;

    return `[${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}]`;
}

// Helper function to remove filler words and repetitions
function cleanStopWords(text: string): string {
    const stopWords = ['uh', 'um', 'er', 'ah', 'hmm', 'hm', 'eh', 'oh'];

    let cleanedText = text;
    stopWords.forEach(word => {
        const pattern = new RegExp(`\\b${word}\\b[,\\s]*`, 'gi');
        cleanedText = cleanedText.replace(pattern, ' ');
    });

    return cleanedText.replace(/\s+/g, ' ').trim();
}

// Memoized transcript segment component
const TranscriptSegment = memo(function TranscriptSegment({
    id,
    timestamp,
    text,
    confidence,
    isStreaming,
    showConfidence,
    speaker,
    showSpeakerName,
    isJumpTarget = false,
}: {
    id: string;
    timestamp: number;
    text: string;
    confidence?: number;
    isStreaming: boolean;
    showConfidence: boolean;
    speaker?: string;
    showSpeakerName: boolean;
    isJumpTarget?: boolean;
}) {
    const displayText = cleanStopWords(text) || (text.trim() === '' ? '[Silence]' : text);

    return (
        <div
            id={`segment-${id}`}
            className={`group mb-3 rounded-md transition-colors ${isJumpTarget ? 'bg-accent-tint' : ''}`}
        >
            <div className="flex items-start gap-2">
                <Tooltip>
                    <TooltipTrigger>
                        <span className="text-xs text-ink-muted mt-1 flex-shrink-0 min-w-[50px]">
                            {formatRecordingTime(timestamp)}
                        </span>
                    </TooltipTrigger>
                    <TooltipContent>
                        {confidence !== undefined && showConfidence && (
                            <ConfidenceIndicator confidence={confidence} showIndicator={showConfidence} />
                        )}
                    </TooltipContent>
                </Tooltip>
                <div className="flex-1">
                    {speaker && showSpeakerName && (
                        <SpeakerChip transcriptId={id} speakerKey={speaker} showName />
                    )}
                    {isStreaming ? (
                        <div className="bg-surface border border-line rounded-lg px-3 py-2">
                            <p className="text-base text-ink leading-relaxed">{displayText}</p>
                        </div>
                    ) : (
                        <LineText lineId={id} text={text} shown={displayText} time={formatRecordingTime(timestamp)} />
                    )}
                </div>
                {/* Hover-only control for lines that don't carry a visible speaker name */}
                {!(speaker && showSpeakerName) && (
                    <SpeakerChip transcriptId={id} speakerKey={speaker} showName={false} />
                )}
            </div>
        </div>
    );
});

export const VirtualizedTranscriptView: React.FC<VirtualizedTranscriptViewProps> = ({
    segments,
    isRecording = false,
    isPaused = false,
    isProcessing = false,
    isStopping = false,
    enableStreaming = false,
    livePreview = null,
    parts,
    showConfidence = true,
    disableAutoScroll = false,
    hasMore = false,
    isLoadingMore = false,
    totalCount = 0,
    loadedCount = 0,
    onLoadMore,
}) => {
    // Create scroll ref first - shared between virtualizer and auto-scroll hook
    const scrollRef = useRef<HTMLDivElement>(null);
    // Ref for infinite scroll trigger element
    const loadMoreTriggerRef = useRef<HTMLDivElement>(null);

    // Force re-render without flushSync (avoids React warning)
    const [, rerender] = useReducer((x: number) => x + 1, 0);

    // Setup virtualizer for efficient rendering of large lists
    const virtualizer = useVirtualizer({
        count: segments.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => 60, // Estimated height per segment
        overscan: 10, // Render extra items above/below viewport
        onChange: () => {
            startTransition(() => {
                rerender();
            });
        },
    });

    // A clicked Ask citation scrolls to its line and marks it briefly (spec F-QA-4)
    const [jumpTarget, setJumpTarget] = useState<string | undefined>();
    useEffect(() => {
        let clear: ReturnType<typeof setTimeout> | undefined;
        const unsubscribe = onJumpToTime((seconds) => {
            const id = segmentAtTime(segments, seconds);
            if (!id) return;
            setJumpTarget(id);
            if (clear) clearTimeout(clear);
            clear = setTimeout(() => setJumpTarget(undefined), 2000);
        });
        return () => {
            unsubscribe();
            if (clear) clearTimeout(clear);
        };
    }, [segments]);

    // Custom hook for auto-scrolling (supports both virtualized and non-virtualized)
    useAutoScroll({
        scrollRef,
        segments,
        isRecording,
        isPaused,
        virtualizer,
        virtualizationThreshold: VIRTUALIZATION_THRESHOLD,
        disableAutoScroll,
        activeSegmentId: jumpTarget,
    });

    // Streaming text effect hook (typewriter animation for new transcripts)
    const { streamingSegmentId, getDisplayText } = useTranscriptStreaming(
        segments,
        isRecording,
        enableStreaming
    );

    // Infinite scroll: IntersectionObserver to trigger loading more
    useEffect(() => {
        if (!onLoadMore || !hasMore || isLoadingMore || isRecording || segments.length === 0) {
            return;
        }

        const triggerElement = loadMoreTriggerRef.current;
        if (!triggerElement) return;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0].isIntersecting && hasMore && !isLoadingMore) {
                    onLoadMore();
                }
            },
            {
                root: null,
                rootMargin: '100px',
                threshold: 0,
            }
        );

        observer.observe(triggerElement);

        return () => observer.disconnect();
    }, [hasMore, isLoadingMore, onLoadMore, isRecording, segments.length]);

    // Scroll-based fallback for fast scrolling
    useEffect(() => {
        if (!onLoadMore || !hasMore || isLoadingMore || isRecording) return;

        const scrollElement = scrollRef.current;
        if (!scrollElement) return;

        let ticking = false;

        const handleScroll = () => {
            if (ticking || isLoadingMore || !hasMore) return;

            ticking = true;
            requestAnimationFrame(() => {
                const { scrollTop, scrollHeight, clientHeight } = scrollElement;
                const scrollBottom = scrollHeight - scrollTop - clientHeight;

                // Trigger load when within 200px of bottom
                if (scrollBottom < 200 && hasMore && !isLoadingMore) {
                    onLoadMore();
                }
                ticking = false;
            });
        };

        scrollElement.addEventListener('scroll', handleScroll, { passive: true });
        return () => scrollElement.removeEventListener('scroll', handleScroll);
    }, [onLoadMore, hasMore, isLoadingMore, isRecording]);

    // Use simple rendering for small lists, virtualization for large lists
    const useVirtualization = segments.length >= VIRTUALIZATION_THRESHOLD;

    return (
        <div ref={scrollRef} className="relative flex flex-col h-full overflow-y-auto px-4 py-2">
            {/* Recording Status Bar - Sticky at top, always visible when recording */}
            <AnimatePresence>
                {isRecording && (
                    <div className="sticky top-0 z-10 bg-paper pb-2">
                        <RecordingStatusBar isPaused={isPaused} />
                    </div>
                )}
            </AnimatePresence>

            {/* Content - add padding when recording to prevent overlap */}
            <div className={isRecording ? 'pt-2' : ''}>
            {segments.length === 0 ? (
                // Empty state
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="text-center text-ink-muted mt-8"
                >
                    {isRecording ? (
                        <>
                            <div className="mt-10 mb-4">
                                <LiveWaveform paused={isPaused} />
                            </div>
                            {livePreview && !isPaused ? (
                                <div className="text-left"><LivePreviewLine preview={livePreview} /></div>
                            ) : (
                            <>
                            <p className="text-sm text-ink-muted">
                                {isPaused ? 'Recording paused' : 'Listening for speech...'}
                            </p>
                            <p className="text-xs mt-1 text-ink-muted">
                                {isPaused ? 'Click resume to continue recording' : 'Speak to see live transcription'}
                            </p>
                            </>
                            )}
                        </>
                    ) : (
                        <>
                            <div className="relative pt-28">
                                <h1 className="font-serif text-4xl text-ink">Welcome to {BRAND.name}</h1>
                                <p className="text-sm mt-2 text-ink-muted">Start a meeting to take notes, or record to see live transcription.</p>
                                <NewMeetingButton className="mt-6" />
                            </div>
                        </>
                    )}
                </motion.div>
            ) : useVirtualization ? (
                // Virtualized rendering for large lists
                <>
                    <div
                        style={{
                            height: virtualizer.getTotalSize(),
                            width: "100%",
                            position: "relative",
                        }}
                    >
                        {virtualizer.getVirtualItems().map((virtualRow) => {
                            const segment = segments[virtualRow.index];
                            const isStreaming = streamingSegmentId === segment.id;

                            return (
                                <div
                                    key={segment.id}
                                    data-index={virtualRow.index}
                                    ref={virtualizer.measureElement}
                                    style={{
                                        position: "absolute",
                                        top: 0,
                                        left: 0,
                                        width: "100%",
                                        transform: `translateY(${virtualRow.start}px)`,
                                    }}
                                >
                                    <ContinuedDivider part={partAt(parts ?? [], segment.timestamp, virtualRow.index > 0 ? segments[virtualRow.index - 1]?.timestamp : null)} />
                                    <TranscriptSegment
                                        id={segment.id}
                                        timestamp={segment.timestamp}
                                        text={getDisplayText(segment)}
                                        confidence={segment.confidence}
                                        isStreaming={isStreaming}
                                        showConfidence={showConfidence}
                                        speaker={segment.speaker}
                                        showSpeakerName={segment.speaker !== segments[virtualRow.index - 1]?.speaker}
                                        isJumpTarget={jumpTarget === segment.id}
                                    />
                                </div>
                            );
                        })}
                    </div>

                    {/* Infinite scroll trigger and loading indicator */}
                    {(hasMore || isLoadingMore) && !isRecording && segments.length > 0 && (
                        <div ref={loadMoreTriggerRef} className="flex justify-center items-center py-4 mt-2">
                            {isLoadingMore ? (
                                <div className="flex items-center gap-2 text-ink-muted">
                                    <div className="w-4 h-4 border-2 border-line-strong border-t-ink rounded-full animate-spin" />
                                    <span className="text-sm">Loading more...</span>
                                </div>
                            ) : hasMore && totalCount > 0 ? (
                                <span className="text-sm text-ink-muted">
                                    Showing {loadedCount} of {totalCount} segments
                                </span>
                            ) : null}
                        </div>
                    )}

                    {/* Listening indicator when recording */}
                    {!isStopping && isRecording && !isPaused && !isProcessing && segments.length > 0 && (
                        livePreview ? <LivePreviewLine preview={livePreview} /> : (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex items-center gap-2 mt-4 text-ink-muted"
                        >
                            <div className="w-2 h-2 bg-accent-strong rounded-full animate-pulse"></div>
                            <span className="text-sm">Listening...</span>
                        </motion.div>
                        )
                    )}
                </>
            ) : (
                // Simple rendering for small lists (better animations)
                <>
                    <div className="space-y-1">
                        {segments.map((segment, index) => {
                            const isStreaming = streamingSegmentId === segment.id;

                            return (
                                <motion.div
                                    key={segment.id}
                                    initial={{ opacity: 0, y: 5 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ duration: 0.15 }}
                                >
                                    <ContinuedDivider part={partAt(parts ?? [], segment.timestamp, index > 0 ? segments[index - 1]?.timestamp : null)} />
                                    <TranscriptSegment
                                        id={segment.id}
                                        timestamp={segment.timestamp}
                                        text={getDisplayText(segment)}
                                        confidence={segment.confidence}
                                        isStreaming={isStreaming}
                                        showConfidence={showConfidence}
                                        speaker={segment.speaker}
                                        showSpeakerName={segment.speaker !== segments[index - 1]?.speaker}
                                        isJumpTarget={jumpTarget === segment.id}
                                    />
                                </motion.div>
                            );
                        })}
                    </div>

                    {/* Infinite scroll trigger (for small lists that grow) */}
                    {(hasMore || isLoadingMore) && !isRecording && segments.length > 0 && (
                        <div ref={loadMoreTriggerRef} className="flex justify-center items-center py-4 mt-2">
                            {isLoadingMore ? (
                                <div className="flex items-center gap-2 text-ink-muted">
                                    <div className="w-4 h-4 border-2 border-line-strong border-t-ink rounded-full animate-spin" />
                                    <span className="text-sm">Loading more...</span>
                                </div>
                            ) : hasMore && totalCount > 0 ? (
                                <span className="text-sm text-ink-muted">
                                    Showing {loadedCount} of {totalCount} segments
                                </span>
                            ) : null}
                        </div>
                    )}

                    {/* Listening indicator when recording */}
                    {!isStopping && isRecording && !isPaused && !isProcessing && segments.length > 0 && (
                        livePreview ? <LivePreviewLine preview={livePreview} /> : (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex items-center gap-2 mt-4 text-ink-muted"
                        >
                            <div className="w-2 h-2 bg-accent-strong rounded-full animate-pulse"></div>
                            <span className="text-sm">Listening...</span>
                        </motion.div>
                        )
                    )}
                </>
            )}
            </div>
        </div>
    );
};

/** The line being spoken (plan PP6): muted, and replaced by the final line when it closes. */
function LivePreviewLine({ preview }: { preview: LivePreview }) {
    const total = Math.max(0, Math.floor(preview.audio_start_time));
    const clock = `${Math.floor(total / 60).toString().padStart(2, '0')}:${(total % 60).toString().padStart(2, '0')}`;
    return (
        <div data-testid="live-preview" aria-live="off" className="mt-2 flex items-start gap-3 text-ink-muted">
            <span className="mt-0.5 shrink-0 font-mono text-xs">[{clock}]</span>
            <p className="text-sm italic leading-relaxed">
                {preview.text}
                <span className="ml-1 inline-block h-2 w-2 animate-pulse rounded-full bg-accent-strong align-middle" aria-hidden="true" />
            </p>
        </div>
    );
}
