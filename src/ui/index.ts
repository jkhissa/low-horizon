import type { UIController } from '../contracts';
import { UIManager } from './UIManager';

export { UIManager };

export function createUIController(): UIController {
  return new UIManager();
}
