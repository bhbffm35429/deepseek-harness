/** Context bridge for the project profile window. */

import { contextBridge, ipcRenderer } from 'electron'
import {
  PROJECT_PROFILES_IPC,
  type ProjectProfilesApi,
  type ProjectProfilesBootstrap,
  type ProjectProfilesView,
} from './project-profiles-api.ts'

const api: ProjectProfilesApi = {
  bootstrap: () => ipcRenderer.invoke(PROJECT_PROFILES_IPC.bootstrap) as Promise<ProjectProfilesBootstrap>,
  create: name => ipcRenderer.invoke(PROJECT_PROFILES_IPC.create, name) as Promise<ProjectProfilesView>,
  activate: name => ipcRenderer.invoke(PROJECT_PROFILES_IPC.activate, name) as Promise<void>,
  remove: name => ipcRenderer.invoke(PROJECT_PROFILES_IPC.remove, name) as Promise<ProjectProfilesView>,
  close: () => ipcRenderer.invoke(PROJECT_PROFILES_IPC.close) as Promise<void>,
}

contextBridge.exposeInMainWorld('dshProjectProfiles', api)
