import type { AudioEngine } from '../contracts';
import { WebAudioEngine, type WebAudioEngineOptions } from './WebAudioEngine';

export { WebAudioEngine, type WebAudioEngineOptions };

export function createAudioEngine(options?: WebAudioEngineOptions): AudioEngine {
  return new WebAudioEngine(options);
}
