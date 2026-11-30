"use client";

import React, { useMemo, useState } from "react";
import { Check, ChevronsUpDown, PencilLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  fieldSamplePreview,
  fieldSearchText,
  type ItemFieldDescriptor,
} from "@/modules/workflows/itemFieldSchema";

type Props = {
  value: string;
  onChange: (path: string) => void;
  fields: ItemFieldDescriptor[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  allowManual?: boolean;
};

export function ItemFieldSelector({
  value,
  onChange,
  fields,
  placeholder = "Select field…",
  className,
  disabled,
  allowManual = true,
}: Props) {
  const [open, setOpen] = useState(false);
  const [manual, setManual] = useState(false);
  const current = String(value || "").trim();
  const selected = fields.find((f) => f.path === current) || null;
  const unavailable = Boolean(current && selected && !selected.available);
  const unknownSaved = Boolean(current && !selected);

  const groups = useMemo(() => {
    const map = new Map<string, ItemFieldDescriptor[]>();
    for (const field of fields) {
      const key = field.group || "Fields";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(field);
    }
    return [...map.entries()];
  }, [fields]);

  const triggerLabel = selected
    ? selected.label
    : current || placeholder;

  if (manual && allowManual) {
    return (
      <div className={cn("flex min-w-0 items-center gap-1", className)}>
        <Input
          className="h-8 min-w-0 flex-1 text-xs"
          value={current}
          placeholder="author.name"
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          title={current || undefined}
        />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-8 shrink-0 px-1.5 text-[10px]"
          onClick={() => setManual(false)}
        >
          List
        </Button>
      </div>
    );
  }

  return (
    <div className={cn("min-w-0", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            disabled={disabled}
            title={
              selected
                ? [
                    selected.path,
                    selected.description,
                    fieldSamplePreview(selected)
                      ? `Sample: ${fieldSamplePreview(selected)}`
                      : null,
                    !selected.available ? "Not in current schema" : null,
                  ]
                    .filter(Boolean)
                    .join("\n")
                : current || placeholder
            }
            className="h-8 w-full justify-between gap-1 px-2 text-xs font-normal"
          >
            <span className="min-w-0 truncate text-left">
              {triggerLabel}
              {unavailable || unknownSaved ? (
                <span className="ml-1 text-amber-600">!</span>
              ) : null}
            </span>
            <ChevronsUpDown className="h-3 w-3 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[min(28rem,var(--radix-popover-trigger-width))] p-0"
          align="start"
        >
          <Command>
            <CommandInput
              placeholder="Search label or path…"
              className="h-8 text-xs"
            />
            <CommandList className="max-h-64">
              <CommandEmpty className="py-3 text-xs">
                {fields.length
                  ? "No matching fields."
                  : "No declared or runtime fields yet."}
              </CommandEmpty>
              {groups.map(([group, rows]) => (
                <CommandGroup key={group} heading={group}>
                  {rows.map((field) => {
                    const sample = fieldSamplePreview(field);
                    return (
                      <CommandItem
                        key={field.path}
                        value={fieldSearchText(field)}
                        className="items-start gap-2 py-1.5 text-xs"
                        onSelect={() => {
                          onChange(field.path);
                          setOpen(false);
                        }}
                      >
                        <Check
                          className={cn(
                            "mt-0.5 h-3 w-3 shrink-0",
                            current === field.path
                              ? "opacity-100"
                              : "opacity-0"
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1">
                            <span className="truncate font-medium">
                              {field.label}
                            </span>
                            {field.optional !== false ? (
                              <span className="text-[9px] text-muted-foreground">
                                optional
                              </span>
                            ) : null}
                            {field.origin === "runtime" ? (
                              <span className="text-[9px] text-muted-foreground">
                                runtime
                              </span>
                            ) : null}
                            {!field.available ? (
                              <span className="text-[9px] text-amber-600">
                                missing
                              </span>
                            ) : null}
                          </div>
                          <div
                            className="truncate text-[10px] text-muted-foreground"
                            title={field.path}
                          >
                            {field.path}
                            {field.type ? ` · ${field.type}` : ""}
                          </div>
                          {field.description || sample ? (
                            <div className="truncate text-[10px] text-muted-foreground">
                              {sample ? `e.g. ${sample}` : field.description}
                            </div>
                          ) : null}
                        </div>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              ))}
              {allowManual ? (
                <CommandGroup>
                  <CommandItem
                    value="manual custom path entry"
                    className="text-xs"
                    onSelect={() => {
                      setManual(true);
                      setOpen(false);
                    }}
                  >
                    <PencilLine className="mr-2 h-3 w-3" />
                    Enter custom path…
                  </CommandItem>
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {(unavailable || unknownSaved) && current ? (
        <p className="mt-0.5 truncate text-[9px] text-amber-700" title={current}>
          Saved path may be unavailable: {current}
        </p>
      ) : null}
    </div>
  );
}
