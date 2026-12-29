import type { Job } from "../core/types.js";
import type { SweepView } from "../core/sweepJobs.js";
import { errorResult, jsonByteSize, structuredResult } from "./toolResult.js";

export interface SweepResultsStructuredOptions {
  /** The guidance for the page, given the cursor the page actually ends at; a plain string takes no cursor. */
  next_step: string | ((next_cursor: number) => string);
  /** Test seam — default reads BJS_MAX_TOOL_RESULT_BYTES. */
  max_bytes?: number;
  /** Where export_skipped wrote the skipped boards, when it did. */
  skipped_boards_file?: string;
}

/** One change below the cursor: a slot's new copy, or its retirement, stamped with the revision it happened at. */
type Change = { kind: "revised"; slot: number; job: Job; at: number } | { kind: "retired"; slot: number; at: number };

/** The view's changes, oldest first, so any prefix of them is a consistent checkpoint. */
function changesOf(view: SweepView): Change[] {
  const changes: Change[] = [];
  (view.revised ?? []).forEach((job, i) =>
    changes.push({
      kind: "revised",
      slot: view.revised_cursors![i]!,
      job,
      at: view.revised_at?.[i] ?? view.revision ?? 0,
    }),
  );
  (view.retired ?? []).forEach((slot, i) =>
    changes.push({ kind: "retired", slot, at: view.retired_at?.[i] ?? view.revision ?? 0 }),
  );
  return changes.sort((a, b) => a.at - b.at || a.slot - b.slot);
}

/** Prefix lengths of `changes` to try: whole revision groups only, all of them first, halving by group down to the first group alone, then none. */
function changeCuts(changes: Change[]): number[] {
  // Where each revision group ends, so no cut can deliver half a revision.
  const ends: number[] = [];
  for (let i = 1; i <= changes.length; i++) {
    if (i === changes.length || changes[i]!.at !== changes[i - 1]!.at) ends.push(i);
  }
  const cuts: number[] = [];
  for (let groups = ends.length; groups > 0; groups = Math.floor(groups / 2)) cuts.push(ends[groups - 1]!);
  // Always tried: the first whole group is the smallest page that still moves the checkpoint.
  if (ends.length) cuts.push(ends[0]!);
  cuts.push(0);
  return [...new Set(cuts)];
}

/** The view with only its first `count` warnings, the rest summarised in one line, so a warning-heavy sweep still fits a page. */
function warningsShown(view: SweepView, count: number): SweepView {
  if (count >= view.warnings.length) return view;
  const hidden = view.warnings.length - count;
  return {
    ...view,
    warnings: [
      ...view.warnings.slice(0, count),
      `… and ${hidden} more warning(s) not shown, to keep this page under the response size limit.`,
    ],
  };
}

/** Counts to try, all of them first, halving down to none. */
function jobCuts(total: number): number[] {
  const cuts: number[] = [];
  for (let n = total; n > 0; n = Math.floor(n / 2)) cuts.push(n);
  cuts.push(0);
  return cuts;
}

function buildPayload(
  view: SweepView,
  jobCount: number,
  changes: Change[],
  changeCount: number,
  opts: SweepResultsStructuredOptions,
) {
  const jobs = view.jobs.slice(0, jobCount);
  const cursors = view.cursors.slice(0, jobCount);
  const allJobs = jobCount === view.jobs.length;
  // Resumed from the slot after the last job shown; with none shown, from the first one not shown.
  const next_cursor = allJobs ? view.next_cursor : jobCount ? cursors.at(-1)! + 1 : view.cursors[0]!;
  const kept = changes.slice(0, changeCount);
  const allChanges = changeCount === changes.length;
  // The checkpoint never passes a change still undelivered: it stops at the last revision this page carries.
  const revision = allChanges ? view.revision : kept.length ? kept.at(-1)!.at : undefined;
  const revisedKept = kept.filter((c): c is Extract<Change, { kind: "revised" }> => c.kind === "revised");
  const retiredKept = kept.filter((c) => c.kind === "retired").map((c) => c.slot);
  const base = typeof opts.next_step === "function" ? opts.next_step(next_cursor) : opts.next_step;
  const notes = [base];
  if (!allJobs) {
    notes.push(
      `Showing ${jobs.length} of ${view.jobs.length} new job(s) in this page; call again with since: ${next_cursor} for the rest.`,
    );
  }
  if (!allChanges) {
    notes.push(
      `Carrying ${kept.length} of ${changes.length} change(s) to jobs already sent; pass since_revision: ${revision ?? "your last revision"} for the rest.`,
    );
  }
  const {
    revised: _r,
    revised_cursors: _rc,
    revised_at: _ra,
    retired: _t,
    retired_at: _ta,
    revision: _v,
    skipped_boards: _s,
    ...rest
  } = view;
  return {
    ...rest,
    jobs,
    // Each job's slot, which revised_cursors and retired refer to; a merge leaves gaps, so position in this list is not a slot.
    cursors,
    next_cursor,
    ...(revision !== undefined ? { revision } : {}),
    ...(revisedKept.length
      ? { revised: revisedKept.map((c) => c.job), revised_cursors: revisedKept.map((c) => c.slot) }
      : {}),
    ...(retiredKept.length ? { retired: retiredKept } : {}),
    next_step: notes.join(" "),
    ...(opts.skipped_boards_file ? { skipped_boards_file: opts.skipped_boards_file } : {}),
    // `search_id` is the same value under the name a comprehensive run uses.
    search_id: view.id,
  };
}

/** Build a schema-valid sweep_results payload that fits under the byte cap, trimming new jobs and changes to old ones each on its own terms. */
export function sweepResultsStructured(view: SweepView, opts: SweepResultsStructuredOptions) {
  const limit = opts.max_bytes ?? Number(process.env.BJS_MAX_TOOL_RESULT_BYTES ?? 2_000_000);
  const changes = changesOf(view);
  for (const changeCount of changeCuts(changes)) {
    for (const jobCount of jobCuts(view.jobs.length)) {
      // A page that moves the client nowhere is no page, unless there was nothing to move.
      const progress = jobCount + changeCount > 0 || (!view.jobs.length && !changes.length);
      if (!progress) continue;
      // Warnings are metadata, so for every page they give way before any job or change does, and only as many as they must.
      const page = (count: number) => buildPayload(warningsShown(view, count), jobCount, changes, changeCount, opts);
      const fits = (count: number) => jsonByteSize(page(count)) <= limit;
      const all = view.warnings.length;
      if (fits(all)) return structuredResult(page(all) as unknown as Record<string, unknown>);
      if (!fits(0)) continue;
      let [most, over] = [0, all];
      while (over - most > 1) {
        const middle = Math.floor((most + over) / 2);
        if (fits(middle)) most = middle;
        else over = middle;
      }
      return structuredResult(page(most) as unknown as Record<string, unknown>);
    }
  }

  // The fixed part of the answer, with no jobs, changes or warnings: when that alone is over the cap, no job is at fault and none should be skipped.
  const bare = buildPayload(warningsShown(view, 0), 0, changes, 0, opts);
  if (jsonByteSize(bare) > limit) {
    return errorResult(
      `The sweep's status and metadata alone exceed ${limit} bytes, before any job is included. Raise BJS_MAX_TOOL_RESULT_BYTES; no job needs to be skipped.`,
    );
  }

  // Nothing that moves the client fits, so nothing is returned and no cursor moves.
  const first = view.cursors[0];
  const oldest = changes[0];
  if (oldest && (first === undefined || jsonByteSize(oldest) >= jsonByteSize(view.jobs[0]))) {
    return errorResult(
      `The change to the job at cursor ${oldest.slot} alone exceeds ${limit} bytes. Raise BJS_MAX_TOOL_RESULT_BYTES to read it, or poll with since: 0 and no since_revision for fresh copies.`,
    );
  }
  return errorResult(
    first === undefined
      ? `Sweep result exceeds ${limit} bytes. Raise BJS_MAX_TOOL_RESULT_BYTES.`
      : `The job at cursor ${first} alone exceeds ${limit} bytes, so this page cannot be returned. ` +
          `Raise BJS_MAX_TOOL_RESULT_BYTES to read it, or poll with since: ${first + 1} to skip that one job knowingly.`,
  );
}
