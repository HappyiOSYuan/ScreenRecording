import { ipcMain } from 'electron'
import { IPC, type LoadedProject } from '@shared/ipc'
import type { ProjectStore } from './ProjectStore'

export function registerProjectIpc(store: ProjectStore): void {
  ipcMain.handle(IPC.projectLoad, (_e, dir: string): Promise<LoadedProject> => store.load(dir))
  ipcMain.handle(IPC.projectSave, (_e, dir: string, project: unknown): Promise<void> => store.save(dir, project))
}
