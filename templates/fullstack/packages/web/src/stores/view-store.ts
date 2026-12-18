import { create } from "zustand";

export type Filter = "全部" | "待完成" | "已完成";
export const useView = create<{ filter: Filter; select: (filter: Filter) => void }>(set => ({
  filter: "全部",
  select: filter => set({ filter }),
}));
