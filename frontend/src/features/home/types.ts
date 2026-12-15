import type { ReactNode, Ref } from "react";

export type CoverPalette = { color: string; light: string };

export type HomeBook = {
  id: string;
  title: string;
  description?: string;
  coverUrl?: string;
  chapterCount?: number;
  wordCount?: number;
  updatedAt?: string;
  resumeTitle?: string;
  palette?: CoverPalette;
  annotation?: string;
};

export type HomeAppearance = {
  material: "mineral" | "paper" | "stage";
  atmosphere: "color" | "image" | "desk";
  arrangement: "free" | "aligned";
  pace: "quick" | "natural" | "slow";
  depth: boolean;
  light: boolean;
  hover: boolean;
};

export const DEFAULT_HOME_APPEARANCE: Readonly<HomeAppearance> = {
  material: "paper",
  atmosphere: "desk",
  arrangement: "free",
  pace: "natural",
  depth: true,
  light: false,
  hover: true,
};

export type ShowcaseContext = {
  book: HomeBook;
  onEnterWorkspace: () => void;
};

export type HomeSceneHandle = { returnToDesk: () => void };

export type HomeHeaderContext = {
  selectedBook: HomeBook | null;
  returnToDesk: () => void;
  onOpenSettings: () => void;
};

export type HomeSceneProps = {
  ref?: Ref<HomeSceneHandle>;
  books: readonly HomeBook[];
  onEnterWorkspace: (bookId: string) => void;
  onNewBook: () => void;
  onImportBook: () => void;
  onOpenSettings: () => void;
  appearance?: Partial<HomeAppearance>;
  renderHeader?: (context: HomeHeaderContext) => ReactNode;
  renderShowcase?: (context: ShowcaseContext) => ReactNode;
};
