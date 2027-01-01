// Pure catalogue for the Drawing tools sheet (replaces the old left rail):
// tab list, sections per tab, and global tool search. DOM-free so tests can
// import it directly.
import { ALT_DRAW_GROUPS, TOOL_SPECS } from './drawingTemplates.js';

export const DRAW_TOOL_TABS = [
  { id: 'favourites', label: 'Favourites' },
  { id: 'trendline', label: 'Lines' },
  { id: 'gannFib', label: 'Fib & Gann' },
  { id: 'patterns', label: 'Patterns' },
  { id: 'forecast', label: 'Measure' },
  { id: 'shapes', label: 'Shapes' },
  { id: 'annotations', label: 'Text' },
  { id: 'emoji', label: 'Emoji' },
  { id: 'cursor', label: 'Cursor' },
];

export function drawingSectionsForTab(tabId, toolFavorites = []) {
  if (tabId === 'favourites') {
    const tools = (Array.isArray(toolFavorites) ? toolFavorites : [])
      .map((id) => TOOL_SPECS[id])
      .filter(Boolean)
      .map((s) => ({ id: s.id, label: s.label }));
    return tools.length ? [{ title: 'Favourites', tools }] : [];
  }
  const group = ALT_DRAW_GROUPS.find((g) => g.id === tabId);
  let sections = group ? group.sections.map((sec) => ({ title: sec.title, tools: sec.tools })) : [];
  if (tabId === 'forecast') {
    sections = [{ title: 'Measure', tools: [{ id: 'measure', label: 'Measure' }] }, ...sections];
  }
  return sections;
}

// Every drawable tool (all rail groups except the emoji picker + Measure).
export function allDrawingTools() {
  const out = [];
  for (const g of ALT_DRAW_GROUPS) {
    for (const sec of g.sections) {
      for (const tl of sec.tools) {
        if (tl.id === 'emoji') continue;
        out.push({ id: tl.id, label: tl.label, section: sec.title || g.label });
      }
    }
  }
  if (!out.some((t) => t.id === 'measure')) out.push({ id: 'measure', label: 'Measure', section: 'Measure' });
  return out;
}

export function searchDrawingTools(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  return allDrawingTools().filter((t) => t.label.toLowerCase().includes(q) || t.id.toLowerCase().includes(q));
}
