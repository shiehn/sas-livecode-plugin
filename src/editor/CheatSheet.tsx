/**
 * CheatSheet — collapsible mini-notation legend + template chips. Documents
 * ONLY what the v1 language implements. Template chips insert a line at the
 * end of the doc (they do not apply).
 */

import React, { useState } from 'react';

export interface CheatSheetProps {
  onInsert(line: string): void;
}

const TEMPLATES: Array<{ label: string; line: string }> = [
  { label: '+ Kick', line: 'kick: s("bd*4")' },
  { label: '+ Hats', line: 'hats: s("hh*8") .gain(0.7)' },
  { label: '+ Bassline', line: 'bass: d("0 ~ 0 <3 5>") .oct(2) .sound("deep sub bass")' },
  { label: '+ Chords', line: 'keys: d("[0,1,2] ~ ~ [0,1,2]") .sound("dusty electric piano")' },
  { label: '+ Arp', line: 'arp: d("0 1 2 3 2 1") .fast(2) .sound("glassy pluck")' },
  { label: '+ Melody', line: 'lead: n("0 2 4 <7 5>") .sound("warm analog lead")' },
];

export function CheatSheet(props: CheatSheetProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 text-[10px] text-sas-muted" data-testid="livecode-cheatsheet">
      <button
        onClick={() => setOpen((o) => !o)}
        className="underline underline-offset-2 hover:text-sas-accent transition-colors"
        data-testid="livecode-cheatsheet-toggle"
      >
        {open ? 'Cheat Sheet ▲' : 'Cheat Sheet ▼'}
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-sm border border-sas-border bg-black/25 p-2">
          <div className="grid grid-cols-3 gap-2 font-mono">
            <div>
              <div className="mb-1 font-sans font-semibold text-sas-text">RHYTHM</div>
              <div>a b c — sequence</div>
              <div>~ — rest</div>
              <div>[a b] — subdivide</div>
              <div>&lt;a b&gt; — one per bar</div>
              <div>a*2 — repeat in slot</div>
              <div>a!3 — replicate</div>
              <div>a@3 — elongate</div>
              <div>a(3,8) — euclid</div>
              <div>[a,b] — stack (chord)</div>
            </div>
            <div>
              <div className="mb-1 font-sans font-semibold text-sas-text">NOTES (follow contract)</div>
              <div>d "0 1 2 3" — chord degrees</div>
              <div className="pl-2">0=root 1=3rd 2=5th 3=7th</div>
              <div>n "0 2 4" — scale degrees</div>
              <div>note "c4 eb4" — snapped to key</div>
              <div>.oct(2) — home octave (2=sub)</div>
              <div>.slow(2) — span 2 bars</div>
            </div>
            <div>
              <div className="mb-1 font-sans font-semibold text-sas-text">SOUNDS</div>
              <div>s "bd sd hh oh cp" — drums</div>
              <div className="pl-2">bd kick · sd snare · hh hat</div>
              <div className="pl-2">oh open-hat · cp clap · rd ride</div>
              <div>bd:2 — pick sample #2</div>
              <div>.sound("warm keys") — synth</div>
              <div>.gain(.7) — velocity (fader = mix)</div>
            </div>
          </div>
          <div className="flex flex-wrap gap-1 border-t border-sas-border pt-2">
            {TEMPLATES.map((t) => (
              <button
                key={t.label}
                onClick={() => props.onInsert(t.line)}
                className="rounded-sm border border-sas-border px-1.5 py-0.5 hover:border-sas-accent hover:text-sas-accent transition-colors"
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="text-[9px] opacity-70">
            One line = one layer = one track. ⌘⏎ applies. 1 cycle = 1 bar (4/4). Piano-roll edits
            last until the layer's next apply.
          </div>
        </div>
      )}
    </div>
  );
}
