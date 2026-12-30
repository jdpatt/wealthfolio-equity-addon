import { Fragment, useMemo, useState } from "react";
import {
  Button,
  Card,
  CardContent,
  Icons,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@wealthfolio/ui";
import { awardLabel, isGone, type Award, type Settings } from "equity-core";
import { fmtCurrency, fmtDate, fmtPrice, fmtShares } from "../format";
import { awardShareSplit, unvestedRows, type UnvestedRow } from "../viewModel";
import { CardHeading, PlanNote, useHideSold } from "./parts";
import { ActionsMenu } from "./menus";
import { GainCell, lotGain, LotStatus } from "./lotStatus";
import type { Sync } from "./sync";
import type { Openers, TabProps } from "./types";


export function AwardsTab({ data, pricing, open, sync }: TabProps) {
  const view = useMemo(() => unvestedRows(data.awards, pricing), [data.awards, pricing]);

  if (data.awards.length === 0) {
    return (
      <Card>
        <CardContent className="space-y-1 py-10 text-center">
          <p className="font-medium">No awards yet</p>
          <p className="text-muted-foreground text-sm">Use Add award at the top right, or import data from Settings.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <VestedCard awards={data.awards} sync={sync} us={data.settings.taxRules === "us"} />
      <AwardList settings={data.settings} awards={data.awards} upcoming={view.rows} open={open} />
    </div>
  );
}

/** Vests that delivered shares: what is still held, what was sold, and whether Wealthfolio has them. */
function VestedCard({ awards, sync, us }: { awards: readonly Award[]; sync: Sync; us: boolean }) {
  const all = sync.view.rows.filter((r) => r.lot.type === "rsu").sort((a, b) => (a.lot.acquired < b.lot.acquired ? 1 : -1));
  const { shown: rows, toggle } = useHideSold(all, isGone);
  if (all.length === 0) return null;
  const byId = new Map(awards.map((a) => [a.id, a]));
  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <CardHeading kicker="Vested" title="Vested shares" aside={toggle} />
        <p className="text-muted-foreground text-xs">Received is net of shares withheld for tax. Cost is the FMV at vest. Gain adds the gain on held shares and on mapped sales.</p>
        <Table aria-label="Vested shares">
          <TableHeader>
            <TableRow>
              <TableHead>Vest date</TableHead>
              <TableHead>Award ID</TableHead>
              <TableHead className="text-end">Received</TableHead>
              <TableHead className="text-end">Held</TableHead>
              <TableHead className="text-end">FMV at vest</TableHead>
              <TableHead className="text-end">Held value</TableHead>
              <TableHead className="text-end">Gain</TableHead>
              {us ? <TableHead>Long-term from</TableHead> : null}
              <TableHead>Status</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={us ? 10 : 9} className="text-muted-foreground py-6 text-center text-sm">
                  Every vest is sold or moved out.
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map((r) => {
              const award = byId.get(r.lot.parentId);
              const { gain, realized } = lotGain(r);
              return (
                <TableRow key={r.lot.key}>
                  <TableCell>
                    {fmtDate(r.lot.acquired)}
                    <div className="text-muted-foreground text-xs">{r.lot.symbol}</div>
                  </TableCell>
                  <TableCell>{award ? awardLabel(award) : ""}</TableCell>
                  <TableCell className="text-end tabular-nums">{fmtShares(r.lot.shares)}</TableCell>
                  <TableCell className="text-end tabular-nums">{fmtShares(r.held)}</TableCell>
                  <TableCell className="text-end tabular-nums">{fmtPrice(r.lot.cost)}</TableCell>
                  <TableCell className="text-end tabular-nums">{r.held > 0 ? fmtCurrency(r.heldValue) : "–"}</TableCell>
                  <GainCell gain={gain} realized={realized} held={r.held} empty={r.held === 0 && realized == null} />
                  {us ? <TableCell>{r.held > 0 && r.longTermDate ? fmtDate(r.longTermDate) : "–"}</TableCell> : null}
                  <TableCell>
                    <LotStatus row={r} sync={sync} />
                  </TableCell>
                  <TableCell>
                    <ActionsMenu label={`Actions for the ${r.lot.acquired} vest`} size="icon-sm" actions={sync.lotActions(r.lot)} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function AwardMenu({ award, open }: { award: Award; open: Openers }) {
  return (
    <ActionsMenu
      label={`Actions for award ${awardLabel(award)}`}
      size="icon-sm"
      actions={[
        { label: "Edit award", icon: Icons.Pencil, onClick: () => open.editAward(award) },
        { label: "Delete award", icon: Icons.Trash, destructive: true, onClick: () => open.deleteAward(award) },
      ]}
    />
  );
}

/** `upcoming`: forecast vests (leave date applied); each award's open under its row. */
function AwardList({ settings, awards, upcoming, open }: { settings: Settings; awards: readonly Award[]; upcoming: readonly UnvestedRow[]; open: Openers }) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <CardHeading kicker="Awards" title="Your awards" />
        <Table aria-label="Awards">
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <span className="sr-only">Vesting schedule</span>
              </TableHead>
              <TableHead>Award ID</TableHead>
              <TableHead>Symbol</TableHead>
              <TableHead>Award date</TableHead>
              <TableHead className="text-end">Total shares</TableHead>
              <TableHead className="text-end">Vested shares</TableHead>
              <TableHead className="text-end">Unvested shares</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {awards.map((a) => {
              const split = awardShareSplit(a);
              const vests = upcoming.filter((r) => r.award.id === a.id);
              const isOpen = expanded.has(a.id);
              const scheduleId = `award-schedule-${a.id}`;
              return (
                <Fragment key={a.id}>
                  <TableRow>
                    <TableCell>
                      {vests.length > 0 ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => toggle(a.id)}
                          aria-expanded={isOpen}
                          aria-controls={scheduleId}
                          aria-label={`${isOpen ? "Hide" : "Show"} vesting schedule for award ${awardLabel(a)}`}
                        >
                          {isOpen ? <Icons.ChevronDown className="size-4" aria-hidden="true" /> : <Icons.ChevronRight className="size-4 rtl:rotate-180" aria-hidden="true" />}
                        </Button>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {awardLabel(a)}
                      <PlanNote rec={a} settings={settings} />
                      {a.notes ? <div className="text-muted-foreground text-xs">{a.notes}</div> : null}
                      {a.fmvBasis ? <div className="text-muted-foreground text-xs">FMV basis: {a.fmvBasis}</div> : null}
                    </TableCell>
                    <TableCell>{a.symbol}</TableCell>
                    <TableCell>{fmtDate(a.grantDate)}</TableCell>
                    <TableCell className="text-end tabular-nums">{fmtShares(a.totalShares)}</TableCell>
                    <TableCell className="text-end tabular-nums">{fmtShares(split.vested)}</TableCell>
                    <TableCell className="text-end tabular-nums">{fmtShares(split.unvested)}</TableCell>
                    <TableCell>
                      <AwardMenu award={a} open={open} />
                    </TableCell>
                  </TableRow>
                  {isOpen ? (
                    <TableRow id={scheduleId} className="bg-muted/30 hover:bg-muted/30">
                      <TableCell />
                      <TableCell colSpan={7} className="py-2">
                        <Table aria-label={`Vesting schedule for award ${awardLabel(a)}`}>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Vesting date</TableHead>
                              <TableHead className="text-end">Quantity</TableHead>
                              <TableHead className="text-end">Current market value</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {vests.map((r) => (
                              <TableRow key={r.key}>
                                <TableCell>{fmtDate(r.vestDate)}</TableCell>
                                <TableCell className="text-end tabular-nums">{fmtShares(r.shares)}</TableCell>
                                <TableCell className="text-end tabular-nums">{fmtCurrency(r.value)}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
