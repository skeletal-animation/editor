/** Whether the auto-rig dialog is open, and the file whose layers it is about. */
import type { PsdFile, PsdLayer } from '@/core/import/psd';
import type { Id } from '@/core/model';
import { createStore, useStore } from './store';

/** A file an AI made from one picture, just imported, and the slot each of its layers went to: what it left out can still be added. */
export interface LayeredSource {
  file: PsdFile;
  slots: ReadonlyMap<PsdLayer, Id>;
  /** The picture it was made from, when it came along: the layers are restored from it right away. */
  picture?: File;
}

const autoRigDialogStore = createStore<{ open: boolean; source: LayeredSource | null }>({ open: false, source: null });
export const useAutoRigDialog = (): boolean => useStore(autoRigDialogStore, (s) => s.open);
export const useAutoRigSource = (): LayeredSource | null => useStore(autoRigDialogStore, (s) => s.source);
export const openAutoRig = (source: LayeredSource | null = null) => autoRigDialogStore.set({ open: true, source });
export const closeAutoRig = () => autoRigDialogStore.set({ open: false, source: null });
