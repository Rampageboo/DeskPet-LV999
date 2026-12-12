const paths: Record<string, string> = {
  Pet: 'M4 11 3 3l6 4h6l6-4-1 8a8 8 0 0 1-16 0ZM9 12v1m6-1v1m-4 3h2',
  Search: 'M17 17l4 4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  Home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
  Battery: 'M3 8h15v9H3ZM18 11h3v3h-3M7 8v9M11 8v9',
  Shelf: 'M3 4h18M3 12h18M3 20h18M6 4v4h4V4M13 12v4h5v-4M6 16v4h3v-4',
  Workspaces: 'm12 3 10 5-10 5L2 8Zm-9 9 9 5 9-5M3 17l9 5 9-5',
  Routing: 'M12 6v5M5 18v-3l7-4 7 4v3M10 3h4v4h-4ZM3 18h4v4H3Zm14 0h4v4h-4Z',
  Content: 'M5 3h10l4 4v14H5ZM14 3v5h5M9 12h6M9 16h6',
  Clients: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 4a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-3.87M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  Migration: 'M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4',
  Logs: 'M5 3h14v18H5ZM9 7h6M9 11h6M9 15h4',
  Settings: 'm10 3-1 3-3 1-3 3 2 2-1 3 3 3 3-1 2 2 3-1 1-3 3-1 1-3-2-2 1-3-3-3-3 1-2-2Zm5 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
};
export function NavIcon({ name }: { name: string }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
