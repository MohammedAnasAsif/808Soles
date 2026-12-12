import { ChevronDown, ChevronUp, Infinity as InfinityIcon, X } from 'lucide-react';
import { useState } from 'react';
import { usePlayer } from '../store/player';
import { useSettings } from '../store/settings';
import { Artwork } from './Artwork';
import { RepeatButton, ShuffleButton } from './controls';
import { artistNames } from '../lib/hooks';

export function QueueView() {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const source = usePlayer((s) => s.source);
  const jumpTo = usePlayer((s) => s.jumpTo);
  const removeAt = usePlayer((s) => s.removeAt);
  const move = usePlayer((s) => s.move);
  const clearUpcoming = usePlayer((s) => s.clearUpcoming);
  const clearAutoplay = usePlayer((s) => s.clearAutoplay);
  const status = usePlayer((s) => s.radioStatus);
  const suppressed = usePlayer((s) => s.autoplaySuppressed);
  const autoplay = useSettings((s) => s.autoplay);
  const mode = useSettings((s) => s.autoplayLanguage);
  const set = useSettings((s) => s.set);
  const [dragged, setDragged] = useState<number | null>(null);
  const upcoming = queue.slice(index + 1).map((track, offset) => ({ track, i: index + 1 + offset }));
  const manual = upcoming.filter(({ track }) => !track.automatic);
  const automatic = upcoming.filter(({ track }) => track.automatic);
  const activeAutoplay = autoplay && !suppressed;
  const iconButton = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/65 hover:bg-white/10 disabled:opacity-25';

  const row = ({ track, i }: (typeof upcoming)[number], before?: number, after?: number) => (
    <div key={`${track.id}-${i}`}
      draggable={!track.automatic}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(i));
        setDragged(i);
      }}
      onDragEnd={() => setDragged(null)}
      onDragOver={(event) => {
        if (dragged !== null && !track.automatic) event.preventDefault();
      }}
      onDrop={(event) => {
        if (dragged === null || track.automatic) return;
        event.preventDefault();
        move(dragged, i);
        setDragged(null);
      }}
      className="group flex items-center gap-1 rounded-lg px-2 py-1.5 hover:bg-white/10">
      <button type="button" onClick={() => jumpTo(i)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <Artwork src={track.thumb} className="w-11 shrink-0" radius={5} shadow={false} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px]">{track.title}</span>
          <span className="block truncate text-[13px] text-white/55">{artistNames(track.artists)}</span>
        </span>
      </button>
      {!track.automatic && <>
        <button type="button" className={iconButton} disabled={before === undefined}
          aria-label={`Move ${track.title} up`} onClick={() => before !== undefined && move(i, before)}>
          <ChevronUp className="h-4 w-4" />
        </button>
        <button type="button" className={iconButton} disabled={after === undefined}
          aria-label={`Move ${track.title} down`} onClick={() => after !== undefined && move(i, after)}>
          <ChevronDown className="h-4 w-4" />
        </button>
      </>}
      <button type="button" className={iconButton} aria-label={`Remove ${track.title} from queue`} onClick={() => removeAt(i)}>
        <X className="h-4 w-4" />
      </button>
    </div>
  );

  return (
    <div className="flex h-full flex-col text-white">
      <div className="flex items-center justify-between px-6 pb-2 pt-1 md:px-8">
        <div>
          <div className="text-[17px] font-bold">Playing Next</div>
          {source?.label && <div className="text-[13px] text-white/55">From {source.label}</div>}
        </div>
        <div className="flex items-center gap-1">
          <ShuffleButton onDark />
          <RepeatButton onDark />
          <button type="button" aria-label="Autoplay" aria-pressed={activeAutoplay}
            onClick={() => autoplay && suppressed ? usePlayer.getState().resumeAutoplay() : set({ autoplay: !autoplay })}
            className={`pressable flex h-8 w-8 items-center justify-center rounded-md ${activeAutoplay ? 'bg-white/90 text-black/80' : 'text-white/70'}`}>
            <InfinityIcon className="h-[18px] w-[18px]" strokeWidth={2.4} />
          </button>
        </div>
      </div>
      <div className="scroll min-h-0 flex-1 px-4 md:px-6">
        {manual.map((item, offset) => row(item, manual[offset - 1]?.i, manual[offset + 1]?.i))}
        {(automatic.length > 0 || activeAutoplay) && (
          <div className="mb-1 mt-4 flex items-center justify-between px-2">
            <div>
              <h3 className="text-[15px] font-semibold">Autoplay</h3>
              <span className="text-[13px] text-white/55">{mode === 'match' ? 'Match current language' : 'Mix languages'}</span>
            </div>
            {(automatic.length > 0 || status === 'loading') && (
              <button type="button" className="text-[14px] text-white/70 hover:text-white" onClick={clearAutoplay}>Remove autoplay</button>
            )}
          </div>
        )}
        {automatic.map((item) => row(item))}
        {!upcoming.length && (
          <div role="status" className="px-2 py-7 text-center text-[14px] text-white/65">
            {status === 'loading' ? 'Finding similar songs…' : activeAutoplay && status === 'empty' ?
              (mode === 'match' ? 'No confident language matches. Change Autoplay language in Settings to mix languages.' : 'No more recommendations found.') :
              'Nothing queued.'}
          </div>
        )}
        {upcoming.length > 0 && (
          <button type="button" onClick={clearUpcoming} className="mx-2 my-4 text-[14px] font-medium text-white/60 hover:text-white">
            Clear queue
          </button>
        )}
        <div className="h-10" />
      </div>
    </div>
  );
}
