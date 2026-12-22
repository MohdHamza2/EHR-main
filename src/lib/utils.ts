import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { format, parseISO, isValid, differenceInYears } from "date-fns";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(date: Date | string | null | undefined, formatStr = "MMM dd, yyyy"): string {
  if (!date) return "N/A";
  const parsedDate = typeof date === "string" ? parseISO(date) : date;
  if (!isValid(parsedDate)) return "Invalid date";
  return format(parsedDate, formatStr);
}

export function formatDateTime(date: Date | string | null | undefined): string {
  return formatDate(date, "MMM dd, yyyy h:mm a");
}

export function formatTime(date: Date | string | null | undefined): string {
  return formatDate(date, "h:mm a");
}

export function calculateAge(dateOfBirth: Date | string | null | undefined): number | null {
  if (!dateOfBirth) return null;
  const dob = typeof dateOfBirth === "string" ? parseISO(dateOfBirth) : dateOfBirth;
  if (!isValid(dob)) return null;
  return differenceInYears(new Date(), dob);
}

export function truncate(str: string, length: number): string {
  if (str.length <= length) return str;
  return str.slice(0, length) + "...";
}
