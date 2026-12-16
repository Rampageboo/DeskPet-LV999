const paths: Record<string, string> = {
  Expand: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  Collapse: 'M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5',
  Play: 'M7 4l12 8-12 8Z',
  Stop: 'M5 5h14v14H5Z',
  Library: 'M3 4h6v16H3zM12 4v16m3-15 4-1 3 15-4 1zM3 8h6M3 16h6',
  Heart: 'M12 21 3.8 13C-2 7 6 0 12 6c6-6 14 1 8.2 7Z',
  Refresh: 'M20 9A8.5 8.5 0 1 0 20 16M20 3V9H14',
  Folder: 'M3 8V6Q3 4 5 4H10L13 7H19Q21 7 21 9V18Q21 20 19 20H5Q3 20 3 18ZM3 11H21',
  Check: 'M4 12L10 18L20 6',
  Close: 'M6 6l12 12M18 6L6 18',
  Pet: 'M4 11 3 3l6 4h6l6-4-1 8a8 8 0 0 1-16 0ZM9 12v1m6-1v1m-4 3h2',
  Search: 'M17 17l4 4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  Home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
  Battery: 'M3 8h15v9H3ZM18 11h3v3h-3M7 8v9M11 8v9',
  Shelf: 'M3 4h18M3 12h18M3 20h18M6 4v4h4V4M13 12v4h5v-4M6 16v4h3v-4',
  Executor: 'M4 5h16v14H4ZM7 10l3 2-3 2M12 15h5',
  Workspaces: 'm12 3 10 5-10 5L2 8Zm-9 9 9 5 9-5M3 17l9 5 9-5',
  Routing: 'M12 6v5M5 18v-3l7-4 7 4v3M10 3h4v4h-4ZM3 18h4v4H3Zm14 0h4v4h-4Z',
  Content: 'M5 3h10l4 4v14H5ZM14 3v5h5M9 12h6M9 16h6',
  Clients: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 4a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-3.87M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  Logs: 'M5 3h14v18H5ZM9 7h6M9 11h6M9 15h4',
  Settings: 'm10 3-1 3-3 1-3 3 2 2-1 3 3 3 3-1 2 2 3-1 1-3 3-1 1-3-2-2 1-3-3-3-3 1-2-2Zm5 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
};
export function NavIcon({ name }: { name: string }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
