/**
 * @signalsandsorcery/livecode-generator — plugin entry.
 *
 * Live-coding pattern panel (Strudel/Tidal-inspired mini-notation, OWN
 * implementation — no @strudel/* dependencies). One code document per scene:
 * each named layer line (`kick: s("bd*4")`, `bass: d("0 ~ 0 <3 5>")`)
 * materializes as one engine track with stable identity. Degree patterns
 * resolve against the scene contract's chords at each note's beat, so the
 * output is in-key by construction. Drum patterns resolve to factory samples
 * as per-voice tracks. Fully deterministic — no LLM.
 * See LivecodePanel.tsx and src/pattern/.
 */

import type { ComponentType } from 'react';
import type {
  GeneratorPlugin,
  PluginHost,
  PluginUIProps,
  PluginSettingsSchema,
} from '@signalsandsorcery/plugin-sdk';
import { LivecodePanel } from './LivecodePanel';
import manifest from './plugin.json';

class LivecodeGeneratorPlugin implements GeneratorPlugin {
  readonly id = '@signalsandsorcery/livecode-generator';
  readonly displayName = 'Code';
  readonly version = '1.0.0';
  readonly description =
    'Live-coding pattern panel — Strudel/Tidal-inspired mini-notation, own implementation: one code doc per scene, named layers become tracks, degrees follow the scene contract\'s chords per beat, drums resolve to factory samples';
  readonly generatorType = 'midi' as const;
  readonly minHostVersion = '1.0.0';

  private host: PluginHost | null = null;

  async activate(host: PluginHost): Promise<void> {
    this.host = host;
    console.log('[LivecodeGeneratorPlugin] activated');
  }

  async deactivate(): Promise<void> {
    this.host = null;
  }

  getUIComponent(): ComponentType<PluginUIProps> {
    return LivecodePanel;
  }

  getSettingsSchema(): PluginSettingsSchema | null {
    return null;
  }
}

export default LivecodeGeneratorPlugin;
export { LivecodeGeneratorPlugin, LivecodePanel };
export const livecodeManifest = manifest;
