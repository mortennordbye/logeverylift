"use client";

import { usePathname } from "next/navigation";
import { SUB_PAGES, isSubPage } from "./pages";

/** The Account sub-page's title, for its skeleton: a loading file has no route params. */
export function AccountSectionTitle() {
  const section = usePathname().split("/").at(-1) ?? "";
  return <>{isSubPage(section) ? SUB_PAGES[section] : null}</>;
}
