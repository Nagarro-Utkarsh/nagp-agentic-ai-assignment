import { readFile, writeFile } from "node:fs/promises";

export type BookingStatus = "booked" | "checked-in" | "checked-out";
export type BookingAction = "check_in" | "check_out";

export interface Booking {
  guestId: string;
  name: string;
  room: string;
  checkInDate: string;
  checkOutDate: string;
  status: BookingStatus;
  scheduledCheckoutAt?: string;
}

export interface BookingResult {
  ok: boolean;
  message: string;
  booking?: Booking;
}

export class BookingRepository {
  constructor(
    private readonly filePath: string,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(): Promise<Booking[]> {
    const bookings = await this.readBookings();
    return bookings.map((booking) => this.effectiveBooking(booking));
  }

  async view(guestId: string, sessionRoom: string, requestedRoom?: string): Promise<BookingResult> {
    if (requestedRoom && requestedRoom !== sessionRoom) {
      return { ok: false, message: "I can only show the booking for your logged-in room." };
    }

    const booking = (await this.list()).find((entry) => entry.guestId === guestId);
    if (!booking) return { ok: false, message: "I couldn't find a booking for this logged-in guest." };
    if (booking.room !== sessionRoom) {
      return { ok: false, message: "Your session does not match the booking on file. Please contact the front desk." };
    }

    return {
      ok: true,
      booking,
      message: `Room ${booking.room}; check-in ${booking.checkInDate}; checkout ${booking.checkOutDate}; status ${booking.status}.` +
        (booking.scheduledCheckoutAt && booking.status === "checked-in"
          ? ` Scheduled checkout: ${formatLocalTime(new Date(booking.scheduledCheckoutAt))}.`
          : ""),
    };
  }

  async change(
    guestId: string,
    sessionRoom: string,
    action: BookingAction,
    when: string,
  ): Promise<BookingResult> {
    const bookings = await this.readBookings();
    const index = bookings.findIndex((entry) => entry.guestId === guestId);
    if (index < 0) return { ok: false, message: "I couldn't find a booking for this logged-in guest." };

    const booking = this.effectiveBooking(bookings[index]);
    if (booking.room !== sessionRoom) {
      return { ok: false, message: "Your session does not match the booking on file. Please contact the front desk." };
    }

    if (action === "check_in") {
      if (booking.status === "checked-out") {
        return { ok: false, message: "This booking is already checked out and cannot be checked in again." };
      }
      if (booking.status === "checked-in") {
        return { ok: false, message: "You are already checked in." };
      }
      if (!/^(now|immediately)$/i.test(when.trim())) {
        return { ok: false, message: "Scheduled check-in is not supported. Please contact the front desk." };
      }
      if (booking.checkInDate > localDate(this.clock())) {
        return { ok: false, message: `Your check-in date is ${booking.checkInDate}; it has not arrived yet.` };
      }
      booking.status = "checked-in";
    } else {
      if (booking.status === "booked") {
        return { ok: false, message: "You cannot check out before checking in." };
      }
      if (booking.status === "checked-out") {
        return { ok: false, message: "This booking is already checked out." };
      }
      if (!/^(now|immediately)$/i.test(when.trim())) {
        if (booking.scheduledCheckoutAt) {
          return { ok: false, message: `A checkout is already scheduled for ${formatLocalTime(new Date(booking.scheduledCheckoutAt))}.` };
        }
        const scheduledAt = parseCheckoutTime(when, this.clock());
        if (!scheduledAt) {
          return { ok: false, message: "Please specify a future checkout time as 'tomorrow at 7 am' or YYYY-MM-DDTHH:mm in the hostel's local time." };
        }
        booking.scheduledCheckoutAt = scheduledAt.toISOString();
        bookings[index] = booking;
        await writeFile(this.filePath, `${JSON.stringify(bookings, null, 2)}\n`, "utf8");
        return {
          ok: true,
          booking,
          message: `Checkout scheduled for ${formatLocalTime(scheduledAt)}. You remain checked in until then.`,
        };
      }
      booking.status = "checked-out";
      delete booking.scheduledCheckoutAt;
    }

    bookings[index] = booking;
    await writeFile(this.filePath, `${JSON.stringify(bookings, null, 2)}\n`, "utf8");
    const actionLabel = action === "check_in" ? "checked in" : "checked out";
    return {
      ok: true,
      booking,
      message: `You are now ${actionLabel}. Requested timing: ${when}.`,
    };
  }

  private async readBookings(): Promise<Booking[]> {
    return JSON.parse(await readFile(this.filePath, "utf8")) as Booking[];
  }

  private effectiveBooking(booking: Booking): Booking {
    if (!booking.scheduledCheckoutAt) return booking;
    const scheduledTime = Date.parse(booking.scheduledCheckoutAt);
    if (!Number.isFinite(scheduledTime)) throw new Error("Invalid scheduled checkout time in booking data.");
    return booking.status === "checked-in" && scheduledTime <= this.clock().getTime()
      ? { ...booking, status: "checked-out" }
      : booking;
  }
}

function localDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatLocalTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${localDate(date)} ${hours}:${minutes} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`;
}

function parseCheckoutTime(input: string, now: Date): Date | undefined {
  const value = input.trim();
  const tomorrow = /^tomorrow(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(value);
  let year: number;
  let month: number;
  let day: number;
  let hour: number;
  let minute: number;

  if (tomorrow) {
    hour = Number(tomorrow[1]);
    minute = Number(tomorrow[2] ?? "0");
    if (hour < 1 || hour > 12 || minute > 59) return undefined;
    hour = (hour % 12) + (tomorrow[3].toLowerCase() === "pm" ? 12 : 0);
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    year = date.getFullYear();
    month = date.getMonth();
    day = date.getDate();
  } else {
    const absolute = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::00)?$/.exec(value);
    if (!absolute) return undefined;
    year = Number(absolute[1]);
    month = Number(absolute[2]) - 1;
    day = Number(absolute[3]);
    hour = Number(absolute[4]);
    minute = Number(absolute[5]);
  }

  const result = new Date(year, month, day, hour, minute);
  if (result.getFullYear() !== year || result.getMonth() !== month || result.getDate() !== day ||
      result.getHours() !== hour || result.getMinutes() !== minute || result.getTime() <= now.getTime()) {
    return undefined;
  }
  return result;
}
