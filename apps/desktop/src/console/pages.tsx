// Console page registry. A new module adds one entry here (and its page under src/features/<module>/);
// the shell builds the navigation, header and loading/error states from these entries.
import type { ReactNode } from 'react';
import type { Snapshot, AccessiblePage } from '../../../../packages/contracts/src/index.js';
import type { DesktopFeatures } from '../components/DesktopSettings.js';
import { Home } from './Home.js';
import { ShelfPage } from '../features/shelf/ShelfPage.js';
import { ExecutorPage } from '../features/executor/ExecutorPage.js';
import { BatteryPage } from '../features/battery/BatteryPage.js';
import { BatteryRefreshButton } from '../features/battery/BatteryRefreshButton.js';
import { Companion } from '../pet/PetPage.js';
import { PetLibrary } from '../pet/PetLibrary.js';
import { Workspaces } from '../screens/Workspaces.js';
import { ProjectRouting } from '../screens/ProjectRouting.js';
import { Content } from '../screens/Content.js';
import { AIClients } from '../screens/AIClients.js';
import { ActivityLogs, Settings } from '../screens/OtherScreens.js';

export interface NotionState { data: Snapshot | null; error: string | null; loading: boolean; refresh: () => Promise<void> }
export type Destination = { workspaceId: string; page?: AccessiblePage; projectKey?: string; revision?: number };
export type Navigate = (id: string, destination?: Destination) => void;
export interface ConsoleContext { notion: NotionState; desktop: DesktopFeatures; navigate: Navigate; destination?: Destination }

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
  { id: 'Home', label: '概览', hint: '桌宠状态、设备电量和最近活动', group: 'main', render: ctx => <Home ctx={ctx} /> },
  { id: 'Pet', label: '桌宠', hint: '自定义形象和互动，找回移动到屏幕外的桌宠', group: 'main', render: ctx => <Companion library={() => ctx.navigate('Library')} /> },
  { id: 'Library', label: '桌宠图鉴', hint: 'Pet Library · 预览、收藏和切换桌宠', group: 'main', render: ctx => <PetLibrary settings={() => ctx.navigate('Pet')} /> },
  { id: 'Shelf', label: '文件架', hint: '局域网里的电脑之间传文件和剪贴板', group: 'main', render: () => <ShelfPage /> },
  { id: 'Battery', label: '设备电量', hint: '无线鼠标、键盘、耳机和手柄', group: 'main', render: () => <BatteryPage />,
    actions: () => <BatteryRefreshButton /> },
  { id: 'Executor', label: '执行器', hint: 'Claude 在这台电脑上运行的任务、逻辑路径和确认设置', group: 'main', render: () => <ExecutorPage /> },
  { id: 'Workspaces', label: '工作区', hint: '管理 Notion 连接、共享页面和访问状态', group: 'notion', notion: true,
    render: ({ notion, navigate }) => <Workspaces data={notion.data!} refresh={notion.refresh} navigate={navigate} />, actions: notionRefresh },
  { id: 'Routing', label: '项目路由', hint: '把项目标识绑定到已验证的 Notion 根页面', group: 'notion', notion: true,
    render: ({ notion, navigate, destination }) => <ProjectRouting data={notion.data!} refresh={notion.refresh} navigate={navigate} destination={destination}/>, actions: notionRefresh },
  { id: 'Content', label: '内容', hint: '浏览页面和数据库，核对写入审批与结果', group: 'notion', notion: true,
    render: ({ notion, navigate, destination }) => <Content data={notion.data!} refresh={notion.refresh} navigate={navigate} destination={destination}/>, actions: notionRefresh },
  { id: 'Clients', label: 'AI 客户端', hint: '为 Claude Code 和 Codex 分别配置 MCP 权限并测试连接', group: 'notion', notion: true,
    render: ({ notion, navigate }) => <AIClients data={notion.data!} navigate={navigate} />, actions: notionRefresh },
  { id: 'Logs', label: '日志', hint: '发生了什么，哪些需要处理', group: 'notion', notion: true,
    render: ({ notion, destination }) => <ActivityLogs data={notion.data!} destination={destination} />, actions: notionRefresh },
  { id: 'Settings', label: '设置', hint: '桌宠大小、开机启动、更新和诊断信息', group: 'system',
    render: ({ notion, desktop }) => <Settings notion={notion} desktop={desktop} /> },
];

export const groups: Record<ConsolePage['group'], string | null> = { main: null, notion: 'Notion', system: null };

/** Old page names still arrive from the pet and from earlier versions. */
const aliases: Record<string, string> = { Dashboard: 'Home', Migration: 'Routing' };
export const findPage = (id: string) => pages.find(p => p.id === (aliases[id] ?? id));
