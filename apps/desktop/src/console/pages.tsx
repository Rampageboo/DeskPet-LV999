// Console page registry. A new module adds one entry here (and its page under src/features/<module>/);
// the shell builds the navigation, header and loading/error states from these entries.
import type { ReactNode } from 'react';
import type { Snapshot } from '../../../../packages/contracts/src/index.js';
import type { DesktopFeatures } from '../components/DesktopSettings.js';
import { Home } from './Home.js';
import { ShelfPage } from '../features/shelf/ShelfPage.js';
import { BatteryPage } from '../features/battery/BatteryPage.js';
import { refreshBattery } from '../features/battery/useBattery.js';
import { Workspaces } from '../screens/Workspaces.js';
import { ProjectRouting } from '../screens/ProjectRouting.js';
import { Content } from '../screens/Content.js';
import { AIClients } from '../screens/AIClients.js';
import { MigrationManager, ActivityLogs, Settings } from '../screens/OtherScreens.js';

export interface NotionState { data: Snapshot | null; error: string | null; loading: boolean; refresh: () => Promise<void> }
export interface ConsoleContext { notion: NotionState; desktop: DesktopFeatures; navigate: (id: string) => void }

export interface ConsolePage {
  id: string;
  label: string;
  hint: string;
  group: 'main' | 'notion' | 'system';
  /** Pages that need the Notion snapshot; the shell shows loading and error states for them. */
  notion?: boolean;
  render: (ctx: ConsoleContext) => ReactNode;
  actions?: (ctx: ConsoleContext) => ReactNode;
}

const notionRefresh = ({ notion }: ConsoleContext) =>
  <button disabled={notion.loading} onClick={() => void notion.refresh()}>{notion.loading ? '刷新中…' : '刷新'}</button>;

// Notion pages are only rendered once the snapshot exists, so `data!` is safe inside them.
export const pages: ConsolePage[] = [
  { id: 'Home', label: '概览', hint: '桌宠今天替你看着的一切', group: 'main', render: ctx => <Home ctx={ctx} /> },
  { id: 'Shelf', label: '文件架', hint: '局域网里的电脑之间传文件和剪贴板', group: 'main', render: () => <ShelfPage /> },
  { id: 'Battery', label: '设备电量', hint: '无线鼠标、键盘、耳机和手柄', group: 'main', render: () => <BatteryPage />,
    actions: () => <button onClick={() => void refreshBattery()}>立即读取</button> },
  { id: 'Workspaces', label: '工作区', hint: '每个 Notion 工作区单独授权、单独验证', group: 'notion', notion: true,
    render: ({ notion }) => <Workspaces data={notion.data!} refresh={notion.refresh} />, actions: notionRefresh },
  { id: 'Routing', label: '项目路由', hint: '每个项目只有一个明确的目标位置', group: 'notion', notion: true,
    render: ({ notion }) => <ProjectRouting data={notion.data!} refresh={notion.refresh} />, actions: notionRefresh },
  { id: 'Content', label: '内容', hint: '在指定的工作区里读写内容', group: 'notion', notion: true,
    render: ({ notion }) => <Content data={notion.data!} refresh={notion.refresh} />, actions: notionRefresh },
  { id: 'Clients', label: 'AI 客户端', hint: '让 Claude、Codex 等工具连到同一个后端', group: 'notion', notion: true,
    render: ({ notion }) => <AIClients data={notion.data!} />, actions: notionRefresh },
  { id: 'Migration', label: '迁移', hint: '搬到新工作区，原工作区保持不动', group: 'notion', notion: true,
    render: ({ notion }) => <MigrationManager data={notion.data!} />, actions: notionRefresh },
  { id: 'Logs', label: '日志', hint: '发生了什么，哪些需要处理', group: 'notion', notion: true,
    render: ({ notion }) => <ActivityLogs data={notion.data!} />, actions: notionRefresh },
  { id: 'Settings', label: '设置', hint: '开机启动、更新和诊断信息', group: 'system', notion: true,
    render: ({ notion, desktop }) => <Settings data={notion.data!} desktop={desktop} /> },
];

export const groups: Record<ConsolePage['group'], string | null> = { main: null, notion: 'Notion', system: null };

/** Old page names still arrive from the pet and from earlier versions. */
const aliases: Record<string, string> = { Dashboard: 'Home' };
export const findPage = (id: string) => pages.find(p => p.id === (aliases[id] ?? id));
