import { inventoryCommands } from '../domain/inventory';
import type { CommandRegistry } from './engine';

export const registry: CommandRegistry = {
  ...inventoryCommands,
};
