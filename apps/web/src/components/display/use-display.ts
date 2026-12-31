"use client";

import { useSyncExternalStore } from "react";
import { getDisplay, getServerDisplay, subscribeDisplay } from "@/lib/display/store";

export const useDisplay = () => useSyncExternalStore(subscribeDisplay, getDisplay, getServerDisplay);
