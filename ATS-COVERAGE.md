# How ATS coverage was built

Provenance for the platform list, the coverage figures, and the procedure for
adding the next one. Written because the numbers quoted elsewhere ("45% of
109,313 companies") invite a reasonable but wrong assumption about what this
code depends on.

---

## The dataset is research input, not a dependency

Coverage percentages are measured against
[`Invicto69/Jobs-Dataset-bucket`](https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket)
on Hugging Face — specifically `data/companies/companies.parquet`: **109,313
companies**, each labelled with the ATS it uses and its board slug.

**Nothing in `src/` or `scripts/` reads it.** Grep for `huggingface` or
`parquet` in the code and you will find nothing. It was used three ways, all
offline:

1. **To find out which ATS platforms exist at all** — its `ats` column has 32
   distinct values, which is where the candidate list came from.
2. **To size each platform** — the company counts that decide what is worth
   implementing.
3. **To get real slugs for testing** — `check:ats` probes hard-code employer
   boards found this way.

`expand_boards` only ever reaches boards it is *handed*, via URLs from a search.
It holds no company list, which is the constraint the whole design is built
around. If the dataset vanished tomorrow the code would behave identically; only
the ability to restate coverage percentages would be lost.

### Fields used

| Column | Used for |
| --- | --- |
| `ats` | Which platform a company uses — the taxonomy |
| `slug` | Board token, e.g. `harvey`, `gympass` |
| `career_url` | Where the slug alone is not enough — Paylocity's UUID and Workday's `tenant.wdN/site` both live here |
| `name`, `country`, `industry` | Sampling and sanity checks only |

The bucket also holds `data/full/` and `data/minimal/` — ~36GB of actual job
records with `posted_at`, `status` and `close_time`. **Deliberately unused.**
Consuming it would make this a job database, which is exactly the design the
project rejected.

---

## How a platform gets added

The same procedure produced all thirteen. It is mechanical, and the order
matters — each step is cheaper than the next.

**1. Is there a documented board API?**
Greenhouse, Lever, Ashby, SmartRecruiters and Breezy all publish one. Fetch it
and look for a publish timestamp.

**2. Does the listing page embed the data?**
Fetch the `career_url` with plain HTTP and search the HTML for the current year,
then look at which field owns it. This found Paylocity (`"PublishedDate"` inside
an embedded `Jobs` array) and join.com (`__NEXT_DATA__`).

```bash
curl -s "$CAREER_URL" | grep -oE '"[A-Za-z]+":"20[0-9]{2}-[0-9]{2}-[0-9]{2}[^"]*"' | sort -u
```

**3. Does a *posting* page carry it, when the listing does not?**
Personio and Jobvite expose `datePosted`; Rippling exposes `createdOn`. This
costs one request per posting, so it is bounded (`MAX_RIPPLING_DATE_LOOKUPS`).

**4. What does the page actually request?**
When the page is JavaScript-rendered, guessing endpoint paths does not work — it
was tried and every guess 404'd. Drive a headless browser and record the network
instead. This is how ADP, the largest platform, was found after being written
off:

```js
page.on("response", r => { /* keep JSON responses containing a date */ });
await page.goto(careerUrl, { waitUntil: "networkidle" });
```

**5. If there is no date, stop.**
A platform that will not say when a job was posted cannot answer the only
question this tool asks. Paycom reached step 4 with a working API and a JWT
conveniently sitting in the page HTML — and was rejected because `postedOn` was
empty on every posting across every company tried.

### Then, before it counts as supported

- A fetcher in `FETCHERS`, and a `boardFromUrl` branch so search hits resolve to it.
- Unit tests with a stubbed response, including the platform's own quirks —
  Workday's page-size-20 limit, its `"Posted 2 Days Ago"` prose, `30+` refused.
- An entry in `scripts/checkAts.ts` pinned to a real employer board.
- Confidence set honestly: `high` for a real timestamp, `medium` for
  day-resolution prose, `low` for undated.

---

## What the coverage figure does and does not mean

**"24 platforms, 89,583 of 109,314 companies (82%)"** means: 82% of the
companies *in that dataset* use a platform this can expand.

Two of the twenty-four are not in that count at all. The dataset has no label
for Teamtailor or Recruitee, so every company on them falls outside both the
numerator and the denominator — the real figure is higher than 82%, by an amount
this dataset cannot measure. Teamtailor alone claims more than 12,000 customers.
That is the "may miss platforms entirely" caveat below, met in practice.

It does **not** mean:

- 82% of jobs. Company count is not job count; a Workday enterprise board and a
  two-person Breezy board count the same.
- 82% of what a user will find. `expand_boards` only reaches employers a search
  surfaced first, so real coverage in a session is far lower and depends
  entirely on what the search returned.
- 82% of the market. The dataset is itself a sample and may miss platforms
  entirely — the figure is a lower bound on what is missing.

The honest one-line version: *of the companies we can name, we can read the
boards of four in five.*

### The largest single platform is not the one you would guess

BambooHR accounts for **8,326** of those companies — nearly double Greenhouse's
4,514, and more than any other platform bar join.com. It was excluded from this
tool for a long time on the grounds that its board listing states no date, which
is true and beside the point: `datePosted` is on the per-posting detail
endpoint. Reading the listing alone rejects the platform; reading one posting
accepts it.

That is worth stating plainly because it is the most expensive mistake available
here. A platform dismissed on a summary costs every company on it, and nothing
in the output ever says so — the jobs simply are not there.

---

## The three harnesses, and what each actually proves

| Command | Proves | Status |
| --- | --- | --- |
| `npm test` | The parsers handle known response shapes. Network stubbed. | 200 pass |
| `npm run check:ats` | Every platform's contract still holds, live. | 13/13 healthy |
| `npm run compare` | How this compares to the site over the same employers. | 40 found / 0 missed / 0% dead |
| `npm run validate` | Recall against the site's full 38-query fan-out. | **never produced a clean number** |

The last one is the gap. It is built and tested, but every attempt to run it has
been rate-limited before completing, so the original acceptance bar — recall
≥ 70% against the site — remains **unmeasured**. Dead-link rate (0%) and
precision (100%) are measured.

---

## Reproducing the research

```bash
curl -L -o companies.parquet \
  "https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket/resolve/data/companies/companies.parquet"

python3 -c "
import pyarrow.parquet as pq, collections
t = pq.read_table('companies.parquet', columns=['ats','slug','career_url'])
print(collections.Counter(r['ats'] for r in t.to_pylist()).most_common())"
```

That listing is the starting point for both the platform diff in
`IMPROVING-BRIANSJOBSEARCH.md` and the priority order used here.
