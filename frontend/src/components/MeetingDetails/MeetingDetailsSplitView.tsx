'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { FileText, Sparkles } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { HideTranscriptContext, ShowTranscriptTab, SplitSeparator, useSplitLayout } from './useSplitLayout';

const DEFAULT_RATIO = 0.3;

const TABS = [
  { value: 'transcript' as const, label: 'Transcript', icon: FileText },
  { value: 'summary' as const, label: 'Summary', icon: Sparkles },
];

export type MeetingDetailsTab = 'transcript' | 'summary';

interface MeetingDetailsSplitViewProps {
  transcript: ReactNode;
  summary: ReactNode;
  activeTab: MeetingDetailsTab;
  onTabChange: (tab: MeetingDetailsTab) => void;
}

/**
 * A saved meeting: transcript on the left, notes and summary on the right, with a divider that
 * moves from 20 % to 80 % and a Hide transcript button (plan PP1). Narrow windows show tabs.
 */
export function MeetingDetailsSplitView({
  transcript,
  summary,
  activeTab,
  onTabChange,
}: MeetingDetailsSplitViewProps) {
  const layout = useSplitLayout('meetingDetails', DEFAULT_RATIO);
  const [isDesktop, setIsDesktop] = useState(true);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 768px)');
    const updateLayout = () => setIsDesktop(mediaQuery.matches);
    updateLayout();
    mediaQuery.addEventListener('change', updateLayout);
    return () => mediaQuery.removeEventListener('change', updateLayout);
  }, []);

  const hidden = isDesktop && layout.hidden;
  const transcriptPanelProps = isDesktop
    ? { role: 'region' as const, 'aria-label': 'Transcript', tabIndex: -1 }
    : {};
  const summaryPanelProps = isDesktop
    ? { role: 'region' as const, 'aria-label': 'Summary', tabIndex: -1 }
    : {};

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => onTabChange(value as MeetingDetailsTab)}
      className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden"
    >
      <div className="shrink-0 bg-paper px-2 md:hidden">
        <TabsList className="relative h-auto w-full justify-center rounded-none border-b border-line bg-transparent p-0">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            return (
              <TabsTrigger
                key={tab.value}
                value={tab.value}
                className="relative z-10 flex items-center gap-2 rounded-none border-0 bg-transparent px-6 py-4 text-ink-muted data-[state=active]:bg-transparent data-[state=active]:text-accent-strong data-[state=active]:shadow-none hover:text-ink"
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </div>
      <div
        ref={layout.containerRef}
        data-testid="meeting-split"
        className="flex flex-1 min-h-0 min-w-0 flex-col md:flex-row"
        style={{ '--transcript-pane-width': `${layout.ratio * 100}%` } as CSSProperties}
        {...layout.containerProps}
      >
        {hidden && <ShowTranscriptTab onShow={() => layout.setHidden(false)} />}
        <HideTranscriptContext.Provider value={isDesktop ? () => layout.setHidden(true) : null}>
          <TabsContent
            value="transcript"
            forceMount
            className={`mt-0 min-h-0 min-w-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden md:w-[var(--transcript-pane-width)] md:flex-none ${hidden ? '!hidden' : 'flex md:data-[state=inactive]:flex'}`}
            {...transcriptPanelProps}
          >
            {transcript}
          </TabsContent>
        </HideTranscriptContext.Provider>
        {!hidden && (
          <SplitSeparator ratio={layout.ratio} className="hidden md:flex" {...layout.separatorProps} />
        )}
        <TabsContent
          value="summary"
          forceMount
          className="mt-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden md:data-[state=inactive]:flex"
          {...summaryPanelProps}
        >
          {summary}
        </TabsContent>
      </div>
    </Tabs>
  );
}
