/**
 * The scheduled automations. index.ts runs runHourly() once an hour; each job decides for itself
 * whether there is anything to do for each business at this hour, in the business's own time zone.
 *
 * Every job must be safe to run twice in the same hour (mark what was sent, check before sending),
 * must skip paused businesses, and must never text a customer who opted out.
 *
 * To add a job: create src/jobs/<name>.ts exporting a Job, and add it to JOBS below.
 */
import type { HandlerDeps } from "./handlers.ts";
import { remindersJob } from "./jobs/reminders.ts";
import type { Business } from "./types.ts";
import { monthlyReportJob } from "./jobs/report.ts";
import { followUpsJob } from "./jobs/followups.ts";
import { reviewsJob } from "./jobs/reviews.ts";

export type Job = {
  name: string;
  /** Runs for one business. `now` is the run time in ms. */
  run(b: Business, now: number, d: HandlerDeps): Promise<void>;
};

export const JOBS: Job[] = [remindersJob, reviewsJob, followUpsJob, monthlyReportJob];

/** Runs every job for every active business. One failure doesn't stop the others. */
export async function runHourly(d: HandlerDeps, jobs: Job[] = JOBS): Promise<void> {
  const now = d.now();
  const businesses = await d.store.activeBusinesses();
  for (const b of businesses) {
    for (const job of jobs) {
      try {
        await job.run(b, now, d);
      } catch (e) {
        d.log?.("Scheduled job failed", { job: job.name, businessId: b.id, error: String(e) });
      }
    }
  }
}
