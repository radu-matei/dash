import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import {
  autoUpdate, flip, FloatingFocusManager, FloatingPortal, hide, offset, shift, size,
  useClick, useDismiss, useFloating, useInteractions, useListNavigation, useRole, useTypeahead,
} from '@floating-ui/react'
import { Check, ChevronDown, type LucideIcon } from 'lucide-react'
import './dropdown.css'

type Trigger = Pick<ComponentPropsWithoutRef<'button'>, 'id' | 'aria-label' | 'autoFocus' | 'disabled' | 'title' | 'className'>
type Value = string | number
interface Item {
  label: string
  description?: string
  icon?: LucideIcon
  prefix?: ReactNode
  suffix?: ReactNode
  disabled?: boolean
  divider?: boolean
  title?: string
}

interface SelectProps extends Trigger {
  value: Value
  options: readonly (Value | (Item & { value: Value }))[]
  onChange: (value: string) => void
}

export default function Dropdown({ value, options, onChange, ...trigger }: SelectProps) {
  const items = options.map(option => typeof option === 'object' ? option : { label: String(option), value: option })
  const selected = items.findIndex(item => String(item.value) === String(value))
  return <Popup {...trigger} items={items} selected={selected} onPick={index => {
    if (index !== selected) onChange(String(items[index].value))
  }}>
    {items[selected]?.prefix}
    <span className="truncate">{items[selected]?.label ?? String(value)}</span>
    {items[selected]?.suffix}
  </Popup>
}

interface MenuProps extends Trigger {
  children?: ReactNode
  actions: readonly (Item & { run: () => void })[]
}

export function ActionMenu({ actions, ...trigger }: MenuProps) {
  return <Popup {...trigger} items={actions} onPick={index => actions[index].run()} />
}

interface PopupProps extends Trigger {
  items: readonly Item[]
  children?: ReactNode
  selected?: number
  onPick: (index: number) => void
}

// Filters select a value. Command menus invoke an action. Both use the same
// surface and keyboard handling, with distinct roles and selection semantics.
function Popup({ items, selected, children, onPick, className = '', disabled, ...trigger }: PopupProps) {
  const menu = selected === undefined
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<number | null>(null)
  const list = useRef<Array<HTMLButtonElement | null>>([])
  const labels = useRef<Array<string | null>>([])
  const unavailable = disabled || !items.length
  const { refs, context, floatingStyles, middlewareData } = useFloating<HTMLButtonElement>({
    open,
    onOpenChange(next, event, reason) {
      if (reason === 'escape-key') {
        event?.preventDefault() // Keep the surrounding dialog or map open.
        refs.domReference.current?.focus({ preventScroll: true })
      }
      setOpen(next)
    },
    placement: menu ? 'bottom-end' : 'bottom-start',
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(5), flip({ padding: 8 }), shift({ padding: 8 }),
      size({ padding: 8, apply({ availableHeight, availableWidth, rects, elements }) {
        Object.assign(elements.floating.style, {
          minWidth: Math.min(availableWidth, Math.max(menu ? 176 : 164, rects.reference.width)) + 'px',
          maxWidth: Math.min(availableWidth, Math.max(420, rects.reference.width)) + 'px',
          maxHeight: Math.min(320, availableHeight) + 'px',
        })
      } }),
      hide(),
    ],
  })
  const hidden = middlewareData.hide?.referenceHidden
  useEffect(() => { if (unavailable || hidden) setOpen(false) }, [unavailable, hidden])

  const selectedIndex = selected != null && selected >= 0 && !items[selected]?.disabled ? selected : null
  const click = useClick(context)
  const dismiss = useDismiss(context)
  const role = useRole(context, { role: menu ? 'menu' : 'select' })
  const navigation = useListNavigation(context, {
    listRef: list, activeIndex: active, selectedIndex, onNavigate: setActive, loop: true, focusItemOnOpen: true,
  })
  const typeahead = useTypeahead(context, {
    enabled: open, listRef: labels, activeIndex: active, selectedIndex, onMatch: setActive,
  })
  const { getReferenceProps, getFloatingProps, getItemProps } = useInteractions([click, dismiss, role, navigation, typeahead])

  function pick(index: number) {
    if (!items[index] || items[index].disabled) return
    setOpen(false)
    // Let an action hand focus to its destination, e.g. a new request URL.
    refs.domReference.current?.focus({ preventScroll: true })
    onPick(index)
  }

  // Focus can follow the highlighted option by a frame after typeahead.
  // Commit the highlight even if the previous button still has DOM focus.
  function confirm(event: React.KeyboardEvent) {
    if (!open || active === null || event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    pick(active)
  }

  // Escape overflow containers without escaping the browser's top layer.
  const root = refs.domReference.current?.closest<HTMLDialogElement>('dialog[open]') ??
    (document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body)
  return <>
    <button ref={refs.setReference} type="button" disabled={unavailable}
      className={(menu ? 'dropdown-action ' : 'dropdown-trigger ') + className}
      {...getReferenceProps({ ...trigger, onKeyDown: confirm })}>
      {children}<ChevronDown className="dropdown-chevron" aria-hidden="true" size={14} />
    </button>
    {open && <FloatingPortal root={root}>
      <FloatingFocusManager context={context} initialFocus={-1} modal={false} returnFocus={false}>
        <div ref={refs.setFloating} className="dropdown-panel" style={floatingStyles}
          aria-label={trigger['aria-label']} aria-labelledby={trigger.id}
          {...getFloatingProps({ onKeyDown: confirm })}>
          {items.map(({ label, description, icon: Icon, disabled, divider, title, prefix, suffix }, index) => {
            const checked = index === selected
            return <button key={index} ref={element => {
              list.current[index] = element
              labels.current[index] = element && !disabled ? label : null
            }} type="button" className="dropdown-item" title={title} disabled={disabled}
              tabIndex={active === index ? 0 : -1} data-active={active === index} data-divider={divider}
              {...getItemProps({
                ...(menu ? { role: 'menuitem' } : { selected: checked, active: active === index }),
                onClick: () => pick(index),
              })}>
              {Icon && <Icon aria-hidden="true" size={15} />}
              {prefix}
              <span className="dropdown-label">{label}{description && <small>{description}</small>}</span>
              {suffix}
              {checked && <Check size={15} aria-hidden="true" />}
            </button>
          })}
        </div>
      </FloatingFocusManager>
    </FloatingPortal>}
  </>
}
