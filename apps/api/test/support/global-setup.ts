import { fetchRenderTools } from './render-tools.js';

// Vitest runs this once, before the first test file
export default function setup(): void {
  fetchRenderTools();
}
