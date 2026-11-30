"use client";

import React, { useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import {
  listIanaTimezones,
  timezoneOptionLabel,
} from "@/modules/workflows/timezoneOptions";

type Props = {
  value: string;
  onChange: (tz: string) => void;
};

export function TimezonePicker({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const zones = useMemo(() => listIanaTimezones(), []);
  const now = useMemo(() => new Date(), []);
  const current = value || "UTC";

  return (
    <div>
      <Label className="text-xs">Timezone</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className="mt-1 h-8 w-full justify-between px-2 text-xs font-normal"
          >
            <span className="truncate">{timezoneOptionLabel(current, now)}</span>
            <ChevronsUpDown className="ml-1 h-3 w-3 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
          <Command>
            <CommandInput placeholder="Search timezone…" className="h-8 text-xs" />
            <CommandList className="max-h-56">
              <CommandEmpty className="py-2 text-xs">No timezone found.</CommandEmpty>
              <CommandGroup>
                {zones.map((tz) => (
                  <CommandItem
                    key={tz}
                    value={`${tz} ${timezoneOptionLabel(tz, now)}`}
                    className="text-xs"
                    onSelect={() => {
                      onChange(tz);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={cn(
                        "mr-2 h-3 w-3",
                        current === tz ? "opacity-100" : "opacity-0"
                      )}
                    />
                    {timezoneOptionLabel(tz, now)}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
