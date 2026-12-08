import type { components } from "./schema";

type Schemas = components["schemas"];

export type Entry = Schemas["Entry"];
export type Listing = Schemas["Listing"];
export type TrashEntry = Schemas["TrashEntry"];
export type Me = Schemas["Me"];
export type AdminUser = Schemas["AdminUser"];
export type AppPassword = Schemas["AppPassword"];
export type AppPasswordCreated = AppPassword & { secret: string };
export type ErrorCode = Schemas["Error"]["code"];
export type Conflict = "fail" | "replace" | "keep_both";
