'use client';

import { useEffect, useRef } from 'react';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import type { Block, PartialBlock } from '@blocknote/core';
import { useCreateBlockNote } from '@blocknote/react';
import { en } from '@blocknote/core/locales';
import { BlockNoteView } from '@blocknote/shadcn';
import '@blocknote/shadcn/style.css';
import { useTheme } from '@/contexts/ThemeContext';
import { EditorKeyboardExit } from '../BlockNoteEditor/EditorKeyboardExit';
import { onAppendToNotes } from '@/lib/meetingEvents';
import { ImagePlus } from 'lucide-react';
import { toast } from 'sonner';

export interface NotesContent {
  /** Editor JSON, stored so the notes reopen exactly as written */
  blocks: string;
  /** The same notes as Markdown, used by the summary and by Ask */
  markdown: string;
}

/** Parse stored editor JSON; anything unreadable starts an empty editor rather than failing. */
export function parseBlocks(json: string | null | undefined): Block[] | undefined {
  if (!json) return undefined;
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as Block[]) : undefined;
  } catch {
    return undefined;
  }
}

interface NotesEditorProps {
  initialBlocks?: Block[];
  onChange: (content: NotesContent) => void;
  /** Put the cursor in the notes at once, for a meeting just created (spec F-NM-1). */
  autoFocus?: boolean;
  /** Names the folder the notes' images are kept in: the meeting's id, or a recording's session id. */
  noteKey: string;
}

/** Image links in the notes become plain text in Markdown (the summary, Ask, Copy), so no file
 *  path leaves the notes with them (spec F-NOTE-4). */
export function imagesAsText(markdown: string): string {
  return markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, '[image]');
}

/** Save a picked, pasted or dropped image into the app's data folder and return where it shows from. */
export async function saveNoteImage(noteKey: string, file: File): Promise<string> {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error('Use a PNG, JPEG, GIF or WebP image');
  const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
  const path = await invoke<string>('api_save_note_image', { noteKey, fileName: file.name, bytes });
  return convertFileSrc(path);
}

/** Free-form notes read as a page, not as blocks (plan PP2): no hint on every empty line, one
 *  prompt on an empty page. */
const NOTES_DICTIONARY = {
  ...en,
  placeholders: { ...en.placeholders, default: undefined, emptyDocument: 'Write your notes...' },
};

/** A plain rich-text editor for the person's own notes (spec F-NOTE-1). It reads as a page:
 *  no block handles or slash menu; Markdown shortcuts (`-`, `#`, `[]`), Cmd+B/I and a formatting
 *  bar on selected text still work (plan PP2). */
export default function NotesEditor({ initialBlocks, onChange, autoFocus = false, noteKey }: NotesEditorProps) {
  const editor = useCreateBlockNote({
    initialContent: initialBlocks as PartialBlock[] | undefined,
    dictionary: NOTES_DICTIONARY,
    // Pasted and dropped images are saved the same way as the Add image button
    uploadFile: (file: File) => saveNoteImage(noteKey, file),
  });
  const picker = useRef<HTMLInputElement>(null);
  const { theme } = useTheme();

  useEffect(() => {
    if (autoFocus) editor.focus();
  }, [editor, autoFocus]);

  useEffect(() => {
    const unsubscribe = editor.onChange(async () => {
      const markdown = await editor.blocksToMarkdownLossy(editor.document);
      onChange({ blocks: JSON.stringify(editor.document), markdown: imagesAsText(markdown) });
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [editor, onChange]);

  // "Add to note" from Ask appends to the end of the notes (spec F-QA-6)
  useEffect(
    () =>
      onAppendToNotes(async (markdown) => {
        const blocks = await editor.tryParseMarkdownToBlocks(markdown);
        const last = editor.document[editor.document.length - 1];
        if (last) editor.insertBlocks(blocks, last, 'after');
        else editor.replaceBlocks(editor.document, blocks);
      }),
    [editor],
  );

  // Add image: the picker's file goes in after the line the cursor is on (spec F-NOTE-4)
  const addImage = async (file: File) => {
    try {
      const url = await saveNoteImage(noteKey, file);
      const cursor = editor.getTextCursorPosition().block;
      editor.insertBlocks([{ type: 'image', props: { url, caption: '' } }], cursor, 'after');
    } catch (error) {
      toast.error('Could not add the image', { description: String(error) });
    }
  };

  return (
    <EditorKeyboardExit>
      <div className="flex justify-end pb-1">
        <button
          type="button"
          onClick={() => picker.current?.click()}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-sm text-ink-muted hover:bg-surface-hover hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ImagePlus className="h-4 w-4" aria-hidden="true" />
          Add image
        </button>
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          className="hidden"
          aria-label="Choose an image for the notes"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void addImage(file);
          }}
        />
      </div>
      <BlockNoteView editor={editor} theme={theme} sideMenu={false} slashMenu={false} className="quire-notes" />
    </EditorKeyboardExit>
  );
}
