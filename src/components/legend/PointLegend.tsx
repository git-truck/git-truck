import { useEffect, useMemo } from "react"
import { LegendDot } from "~/components/util"
import { useOptions } from "~/contexts/OptionsContext"
import { useData } from "~/contexts/DataContext"
import { useMetricsHierarchyCache } from "~/contexts/MetricContext"
import { CheckboxWithLabel } from "~/components/modals/utils/CheckboxWithLabel"
import {
  useSelectedCategories,
  useIsCategorySelected,
  useSelectCategories,
  useDeselectCategories,
  useResetSelection,
  useHasSelection
} from "~/state/stores/selection"
import { cn } from "~/styling"
import { feature_flags } from "~/feature_flags"
import { PointLegendDistBar } from "~/components/legend/PointLegendDistBar"
import { MULTIPLE_CONTRIBUTORS } from "~/const"
import { useQueryState } from "nuqs"
import {
  createMetricDataForNode,
  mapMetricToCategoryNoun,
  Metrics,
  type CategoricalMetricType,
  type MetricCache,
  type MetricType
} from "~/metrics/metrics"
import { useMetricSearchContext } from "~/components/inspection/MetricInspectionPanel"
import { useClickedObjectPath } from "~/state/stores/clicked-object"
import { Icon } from "~/components/Icon"
import { mdiCheckboxIntermediate, mdiDownload } from "@mdi/js"
import { PaginatedList } from "~/components/inspection/util/PaginatedList"
import { ContributorTableHeader } from "~/components/inspection/util/ContributorTableHeader"
import { findInTree } from "~/shared/utils/tree"
import { getSelectedFilePaths } from "~/components/legend/exportSelectedFiles"

const ITEMS_PER_PAGE = 7

export class PointInfo {
  public readonly color: `#${string}`
  public weight: number
  public children: Map<string, PointInfo>

  constructor(color: `#${string}`, weight: number) {
    this.color = color
    this.weight = weight
    this.children = new Map()
  }

  add(value: number) {
    this.weight += value
  }

  addChild(extension: string, child: PointInfo) {
    if (this.children.has(extension)) {
      this.children.get(extension)?.add(child.weight)
      return
    } else this.children.set(extension, child)
  }
}

export type PointLegendData = {
  entries: Map<string, PointInfo>
  totalWeight: number
}

export function PointLegend() {
  const { searchValue } = useMetricSearchContext()
  const data = useData()

  const { metricType, topContributorCutoff } = useOptions()
  const clickedObjectPath = useClickedObjectPath()
  const hierarchyCache = useMetricsHierarchyCache()
  const isCategorySelected = useIsCategorySelected()
  const selectedCategories = useSelectedCategories()
  const [path] = useQueryState("path")
  const resetSelection = useResetSelection()

  useEffect(() => {
    void resetSelection()
  }, [path, resetSelection])

  const metricCache = useMemo<MetricCache | undefined>(() => {
    const cacheKey = clickedObjectPath
    const rootTree = data.databaseInfo.rootFileTree ?? data.databaseInfo.fileTree

    const subtree = findInTree(rootTree, (node) => node.path === clickedObjectPath)

    if (!subtree) {
      return undefined
    }

    return (
      // Try to get from hierarchy cache first
      hierarchyCache.get(cacheKey)?.caches.get(metricType) ??
      // Fallback to creating metric data for the clicked object
      createMetricDataForNode(
        data,
        subtree,
        data.databaseInfo.colorSeed,
        data.databaseInfo.contributorColors,
        topContributorCutoff
      ).caches.get(metricType)!
    )
  }, [clickedObjectPath, data, metricType, topContributorCutoff, hierarchyCache])

  if (!metricCache?.legend) return null

  const legendData = metricCache.legend as PointLegendData
  const selectedFiles =
    metricType === "TOP_CONTRIBUTOR"
      ? getSelectedFilePaths(
          metricCache.categoriesMap,
          selectedCategories,
          (data.databaseInfo.rootFileTree ?? data.databaseInfo.fileTree).path
        )
      : []

  const exportSelectedFiles = () => {
    if (selectedFiles.length === 0) return
    const blob = new Blob([selectedFiles.join("\n") + "\n"], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = "top-churner-files.txt"
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  const items = Array.from(legendData.entries).sort(([, info1], [, info2]) => {
    if (info1.weight < info2.weight) return 1
    if (info1.weight > info2.weight) return -1
    return 0
  })

  //Differentiate summed weight (entries accumulated), vs total weight (actual amount of entries)
  const summedWeight = items.reduce((sum, [, info]) => sum + info.weight, 0)
  const totalWeight = legendData.totalWeight

  const matchesSearch = (label: string) => label.toLowerCase().includes(searchValue.toLowerCase())

  const filteredItems = searchValue.length > 0 ? items.filter(([label]) => matchesSearch(label)) : items

  return (
    <div className="flex flex-col gap-2">
      {metricType === "TOP_CONTRIBUTOR" ? (
        <div className="flex justify-end">
          <button
            type="button"
            className="btn btn--text size-11 shrink-0 p-2"
            disabled={selectedFiles.length === 0}
            title={`Export selected Top Churner files (${selectedFiles.length})`}
            aria-label="Export selected Top Churner files"
            onClick={exportSelectedFiles}
          >
            <Icon path={mdiDownload} size="1.25em" />
          </button>
        </div>
      ) : null}
      {feature_flags.show_legend_highlight ? (
        <div className={cn("border-border dark:border-border-dark flex flex-wrap gap-0.5 rounded-lg border p-2")}>
          {items
            .filter(([label]) => isCategorySelected(label))
            .map(([label, info]) => (
              <div key={label} title={label} className="flex items-center truncate text-sm">
                <LegendDot dotColor={info.color} />
                {label}
              </div>
            ))}
        </div>
      ) : null}
      <div className="flex flex-col gap-2">
        {/* DISTBAR still uses summed weight of items, as it cannot distribute width when weight > 100% */}
        <PointLegendDistBar items={items} totalWeight={summedWeight} />
      </div>
      <PaginatedList items={filteredItems} itemsPerPage={ITEMS_PER_PAGE} itemHeight={20} headerHeight={55}>
        {(shownItems, { totalPages }) => (
          <PointLegendTable
            items={shownItems}
            totalWeight={totalWeight}
            metricType={metricType}
            maxTotalPages={totalPages}
          />
        )}
      </PaginatedList>
    </div>
  )
}

function PointLegendHeader({ metricType }: { metricType: MetricType }) {
  return (
    <ContributorTableHeader>
      <p>{Metrics[metricType as keyof typeof Metrics].name}</p>
      <p className="text-right text-xs"># Files</p>
      <p className="min-w-12 text-right text-xs">% Files</p>
      <Icon path={mdiCheckboxIntermediate} size={1} className="invisible" />
    </ContributorTableHeader>
  )
}

function PointLegendTable({
  items,
  totalWeight,
  metricType
}: {
  items: [string, PointInfo][]
  totalWeight: number
  metricType: MetricType
  maxTotalPages: number
}) {
  return (
    <div className="flex flex-col gap-2">
      <div
        className={cn(
          "grid grid-cols-[max-content_1fr_max-content_minmax(calc(12*var(--spacing)),max-content)_max-content] items-center justify-between gap-x-2"
        )}
      >
        <PointLegendHeader metricType={metricType} />

        {items.length === 0 ? (
          <div className="text-tertiary-text dark:text-tertiary-text-dark col-span-full flex items-center justify-center text-sm">
            No {mapMetricToCategoryNoun[metricType as CategoricalMetricType]} match your current filters{" "}
          </div>
        ) : (
          items.map(([label, info]) => (
            <PointLegendEntry key={label} label={label} info={info} totalWeight={totalWeight} />
          ))
        )}
      </div>
    </div>
  )
}

function PointLegendEntry({ label, info, totalWeight }: { label: string; info: PointInfo; totalWeight: number }) {
  const { metricType } = useOptions()
  const isContributorRelatedLegend = metricType === "TOP_CONTRIBUTOR" || metricType === "CONTRIBUTORS"

  const selectedCategories = useSelectedCategories()
  const hasSelection = useHasSelection()

  const selectCategories = useSelectCategories()
  const deselectCategories = useDeselectCategories()

  const isSelected = useIsCategorySelected()

  const isOnlySelectedCategory = isSelected(label) && selectedCategories.length === 1

  const labelIsSelected = isSelected(label)
  const dotColor = info.color

  return (
    <div className="group/pointentry contents">
      <CheckboxWithLabel
        key={String(labelIsSelected)}
        className="contents"
        checkBoxClassName={cn("ml-auto transition-opacity duration-200 group-hover/pointentry:opacity-100", {
          "opacity-15": hasSelection && !labelIsSelected
        })}
        intermediate={!hasSelection}
        checked={labelIsSelected}
        onChange={(evt) => {
          if (!hasSelection || evt.target.checked) {
            void selectCategories([label, ...(info.children ? Array.from(info.children.keys()) : [])])
          } else {
            void deselectCategories([label, ...(info.children ? Array.from(info.children.keys()) : [])])
          }
        }}
      >
        {isContributorRelatedLegend ? (
          <LegendDot
            key={dotColor}
            dotColor={dotColor}
            contributorColorToChange={label}
            className={cn("transition-opacity duration-50 group-hover/pointentry:opacity-100", {
              "opacity-15": hasSelection && !labelIsSelected
            })}
          />
        ) : (
          <LegendDot
            key={dotColor}
            dotColor={dotColor}
            className={cn("transition-opacity duration-50 group-hover/pointentry:opacity-100", {
              "opacity-15": hasSelection && !labelIsSelected
            })}
          />
        )}
        <span
          className={cn(
            "group-hover/pointentry:text-blue-primary truncate font-bold transition-opacity duration-200 group-hover/pointentry:opacity-100",
            {
              "text-secondary-text dark:text-secondary-text-dark": !labelIsSelected,
              "opacity-15": hasSelection && !labelIsSelected,
              "italic underline": label === "Other" || label === MULTIPLE_CONTRIBUTORS
            }
          )}
          title={
            !hasSelection
              ? `Highlight ${label} exclusively`
              : isOnlySelectedCategory
                ? "Highlight all categories"
                : labelIsSelected
                  ? `Remove ${label} from filter`
                  : `Add ${label} to filter`
          }
        >
          {label}
        </span>
        <span
          className={cn(
            "text-tertiary-text dark:text-tertiary-text-dark text-right text-xs transition-opacity duration-200 group-hover/pointentry:opacity-100",
            {
              "opacity-15": hasSelection && !labelIsSelected
            }
          )}
        >
          {info.weight.toLocaleString()}
        </span>
        <span
          className={cn(
            "text-tertiary-text dark:text-tertiary-text-dark min-w-12 text-right text-xs transition-opacity duration-50 group-hover/pointentry:opacity-100",
            {
              "opacity-15": hasSelection && !labelIsSelected
            }
          )}
        >
          {((info.weight / totalWeight) * 100).toLocaleString(undefined, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1
          })}
          %
        </span>
      </CheckboxWithLabel>
    </div>
  )
}
