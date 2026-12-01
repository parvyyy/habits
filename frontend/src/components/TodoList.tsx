import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { blankTodo, isDivider, type Todo } from '../api'

const SLIDE_MS = 150 // how long lines take to slide to a new place
const EDGE = 48 // px: dragging a line this close to the top or bottom scrolls the list
const EDGE_SPEED = 12 // px per frame, at the very edge

// The same list with item `from` moved to position `to`.
function move<T>(list: T[], from: number, to: number) {
  const moved = [...list]
  moved.splice(to, 0, ...moved.splice(from, 1))
  return moved
}

type Props = {
  todos: Todo[]
  onChange: (todos: Todo[]) => void
}

// A to-do list written straight onto the page. Enter on a line with
// something in it adds a new line below; Backspace on an empty line removes
// it. Ticking a line's circle strikes it through (and makes it read-only
// until it's unticked). Hovering a line shows a bin on its right that
// removes it, and Ctrl+Z (or Cmd+Z) puts binned lines back, latest first.
// A line too long to fit can be scrolled sideways.
//
// Lines can be dragged into a new order by the grip that shows on their left
// when hovered, or moved with Alt+Up / Alt+Down while typing in one.
// Dragging near the top or bottom scrolls the list.
//
// A small "today" divider sits among the lines, and can be dragged (or moved
// with the up and down arrows) like them. The list opens scrolled so it's at
// the top, which keeps whatever's above it, like finished tasks, out of view
// without removing it.
//
// The list fills the box it's put in (which must be positioned) and scrolls
// up and down inside it, reaching a little past its sides so the grips and
// lifted lines aren't cut off.
function TodoList({ todos, onChange }: Props) {
  const [added, setAdded] = useState<string | null>(null) // the line just added, to focus it
  const [dragging, setDragging] = useState<string | null>(null) // the line being dragged
  const scroller = useRef<HTMLDivElement>(null)
  const spacer = useRef<HTMLDivElement>(null)
  const pointerY = useRef(0) // where the pointer is while dragging
  const list = useRef<HTMLUListElement>(null)
  const dividerRow = useRef<HTMLLIElement>(null)
  const rows = useRef(new Map<string, HTMLLIElement>())
  const inputs = useRef(new Map<string, HTMLInputElement>())
  const tops = useRef(new Map<string, number>()) // where each line was last drawn
  const binned = useRef<{ todo: Todo; at: number }[]>([]) // lines put in the bin, and where they were, latest last

  // When lines change places, slide each from where it was to where it is
  // now, rather than jumping.
  useLayoutEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const [id, row] of rows.current) {
      const was = tops.current.get(id)
      const now = row.offsetTop
      if (!still && was !== undefined && was !== now) {
        row.animate([{ translate: `0 ${was - now}px` }, { translate: '0 0' }], { duration: SLIDE_MS, easing: 'ease-out' })
      }
      tops.current.set(id, now)
    }
  })

  // How far down the list has to scroll for the divider to be at the top
  // (where the first line sits when it isn't scrolled).
  const dividerTop = useCallback(() => {
    const first = list.current?.firstElementChild as HTMLElement | null | undefined
    return dividerRow.current && first ? dividerRow.current.offsetTop - first.offsetTop : 0
  }, [])

  // Blank space under the last line, just enough that the divider can always
  // be scrolled to the top, however few lines are below it.
  const fitSpacer = useCallback(() => {
    if (!scroller.current || !spacer.current || !list.current) return
    const room = dividerTop() + scroller.current.clientHeight - list.current.offsetHeight
    spacer.current.style.height = `${Math.max(0, room)}px`
  }, [dividerTop])
  useLayoutEffect(fitSpacer)
  useEffect(() => {
    const observer = new ResizeObserver(fitSpacer)
    if (scroller.current) observer.observe(scroller.current)
    return () => observer.disconnect()
  }, [fitSpacer])

  // Open with the divider at the top.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = dividerTop()
  }, [dividerTop])

  const lineCount = todos.filter((todo) => !isDivider(todo)).length

  const update = (id: string, change: Partial<Todo>) =>
    onChange(todos.map((todo) => (todo.id === id ? { ...todo, ...change } : todo)))

  // Takes a line off the list, leaving a blank one if it was the last, and
  // keeps it so it can be put back (unless there was nothing written on it).
  function remove(id: string) {
    const at = todos.findIndex((todo) => todo.id === id)
    if (at === -1) return
    if (todos[at].text.trim()) binned.current.push({ todo: todos[at], at })
    const rest = todos.filter((todo) => todo.id !== id)
    onChange(rest.every(isDivider) ? [...rest, blankTodo()] : rest)
  }

  // Ctrl+Z (or Cmd+Z) puts the last binned line back where it was. While
  // typing in a line, the system's own undo shortcut is left alone, to undo
  // the typing.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'z' || event.shiftKey || event.altKey || !(event.ctrlKey || event.metaKey)) return
      const mac = /Mac|iPhone|iPad/.test(navigator.platform)
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement
      if (typing && (mac ? event.metaKey : event.ctrlKey)) return
      const last = binned.current.pop()
      if (!last) return
      event.preventDefault()
      // The blank line left when the last one was binned gives way to it.
      const lines = todos.filter((todo) => !isDivider(todo))
      const lone = lines.length === 1 && !lines[0].text.trim()
      const rest = lone ? todos.filter((todo) => todo !== lines[0]) : todos
      const at = Math.min(last.at, rest.length)
      onChange([...rest.slice(0, at), last.todo, ...rest.slice(at)])
      setAdded(last.todo.id) // an unticked line gets the cursor back
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [todos, onChange])

  // While dragging, the line takes whichever place is nearest the pointer.
  // This listens on the whole window: the line is moved around the page as
  // it changes place, and the browser stops sending its grip pointer events
  // when that happens.
  useEffect(() => {
    const box = scroller.current
    if (!dragging || !box) return
    const place = () => {
      const from = todos.findIndex((todo) => todo.id === dragging)
      if (from === -1 || !list.current) return
      const y = pointerY.current - list.current.getBoundingClientRect().top
      const middles = todos.map((todo) => {
        const row = rows.current.get(todo.id)!
        return row.offsetTop + row.offsetHeight / 2
      })
      const to = middles.reduce((best, middle, i) => (Math.abs(middle - y) < Math.abs(middles[best] - y) ? i : best), 0)
      if (to !== from) onChange(move(todos, from, to))
    }
    const onMove = (event: PointerEvent) => {
      pointerY.current = event.clientY
      place()
    }
    const onUp = () => setDragging(null)

    // Near the top or bottom of the list, it scrolls (faster the nearer the
    // edge) and the line keeps up with it.
    let frame = requestAnimationFrame(function scrollAtEdge() {
      const { top, bottom } = box.getBoundingClientRect()
      const y = pointerY.current
      // How far into the top edge (up) or bottom edge (down) the pointer is.
      const up = Math.min(EDGE, top + EDGE - y)
      const down = Math.min(EDGE, y - (bottom - EDGE))
      const by = up > 0 ? -up : down > 0 ? down : 0
      if (by) {
        const was = box.scrollTop
        box.scrollTop += Math.sign(by) * Math.max(1, (Math.abs(by) / EDGE) * EDGE_SPEED)
        if (box.scrollTop !== was) place()
      }
      frame = requestAnimationFrame(scrollAtEdge)
    })

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    box.addEventListener('scroll', place) // e.g. the wheel, while dragging
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      box.removeEventListener('scroll', place)
    }
  }, [dragging, todos, onChange])

  // Browsers only scroll a text box sideways while it's being typed in, so a
  // long line that isn't would stay cut off. This scrolls any line's text box
  // on a sideways swipe (or Shift + wheel), like the ticked lines. It listens
  // on the list itself because React's wheel listener can't stop the page (or
  // a swipe back through history) from moving too.
  useEffect(() => {
    const ul = list.current
    if (!ul) return
    const onWheel = (event: WheelEvent) => {
      const input = event.target
      if (!(input instanceof HTMLInputElement)) return
      const sideways = event.deltaX || (event.shiftKey ? event.deltaY : 0)
      if (!sideways || Math.abs(event.deltaY) > Math.abs(sideways)) return // mostly up or down: scroll the list
      const by = sideways * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 20 : 1)
      const end = input.scrollWidth - input.clientWidth
      const next = Math.max(0, Math.min(end, input.scrollLeft + by))
      if (next === input.scrollLeft) return // already at that end
      event.preventDefault()
      input.scrollLeft = next
    }
    ul.addEventListener('wheel', onWheel, { passive: false })
    return () => ul.removeEventListener('wheel', onWheel)
  }, [])

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>, todo: Todo, i: number) {
    if (event.key === 'Enter' && todo.text.trim()) {
      event.preventDefault()
      const line = blankTodo()
      onChange([...todos.slice(0, i + 1), line, ...todos.slice(i + 1)])
      setAdded(line.id)
    }
    if (event.key === 'Backspace' && todo.text === '' && lineCount > 1) {
      event.preventDefault() // don't delete a character from the line we move to
      onChange(todos.filter((t) => t.id !== todo.id))
      // The cursor goes to the nearest line that can be typed in, above first.
      const nearest = [...todos.slice(0, i).reverse(), ...todos.slice(i + 1)].find((t) => inputs.current.has(t.id))
      if (nearest) inputs.current.get(nearest.id)?.focus()
    }
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      const to = i + (event.key === 'ArrowUp' ? -1 : 1)
      if (to >= 0 && to < todos.length) onChange(move(todos, i, to)) // the input keeps focus as it moves
    }
  }

  // Picks a line (or the divider) up to drag it.
  function startDrag(event: React.PointerEvent, todo: Todo) {
    event.preventDefault() // no text selection while dragging
    if (event.button !== 0) return
    pointerY.current = event.clientY
    setDragging(todo.id)
  }

  const rowRef = (todo: Todo) => (el: HTMLLIElement | null) => {
    if (el) rows.current.set(todo.id, el)
    else rows.current.delete(todo.id)
    if (isDivider(todo)) dividerRow.current = el
  }

  // The line being dragged is lifted off the page, like a slip of paper
  // (drawn behind it, a little bigger, so nothing inside moves).
  const row = (todo: Todo) =>
    `group relative isolate flex items-center transition-[rotate,scale] ${dragging === todo.id ? 'z-10 -rotate-1 scale-105 before:absolute before:-inset-x-2.5 before:-inset-y-1 before:-z-10 before:rounded-wobbly-sm before:bg-card before:shadow-card' : ''}`

  return (
    <div ref={scroller} className="quiet-scroll absolute inset-y-0 -right-3 -left-6 pr-3 pl-6">
      <ul ref={list} aria-label="To do" className="relative flex flex-col gap-2 px-1 pt-3.5 pb-3">
        {todos.map((todo, i) =>
          isDivider(todo) ? (
            <li key={todo.id} ref={rowRef(todo)} className={`h-6 ${row(todo)}`}>
              <button
                type="button"
                aria-label="Today divider: drag to move it, or use the up and down arrows"
                onPointerDown={(event) => startDrag(event, todo)}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                  event.preventDefault()
                  const to = i + (event.key === 'ArrowUp' ? -1 : 1)
                  if (to >= 0 && to < todos.length) onChange(move(todos, i, to)) // it keeps focus as it moves
                }}
                className={`flex h-full flex-1 touch-none items-center gap-2 text-sm/none text-pencil/70 outline-none ${dragging === todo.id ? 'cursor-grabbing' : 'cursor-grab'}`}
              >
                <span
                  className={`absolute -left-6 flex h-full w-5 items-center justify-center transition-opacity group-hover:opacity-60 group-has-focus-visible:opacity-100 [@media(hover:none)]:opacity-40 ${dragging === todo.id ? 'opacity-100' : 'opacity-0'}`}
                >
                  <Grip />
                </span>
                <span className="pt-0.5">today</span>
                <span className="wavy-line h-1 flex-1 bg-ink/15" />
              </button>
            </li>
          ) : (
            <li key={todo.id} ref={rowRef(todo)} className={`gap-2.5 ${row(todo)}`}>
              <button
                type="button"
                aria-label={`Move ${todo.text || 'this line'} (or Alt+Up and Alt+Down while typing)`}
                onPointerDown={(event) => startDrag(event, todo)}
                className={`absolute -left-6 flex h-7 w-5 touch-none items-center justify-center transition-opacity group-hover:opacity-60 hover:opacity-100! focus-visible:opacity-100 [@media(hover:none)]:opacity-40 ${dragging === todo.id ? 'cursor-grabbing opacity-100' : 'cursor-grab opacity-0'}`}
              >
                <Grip />
              </button>
    
              <button
                type="button"
                role="checkbox"
                aria-checked={todo.done}
                aria-label={todo.text ? `Done: ${todo.text}` : 'Done'}
                disabled={!todo.text.trim()}
                onClick={() => update(todo.id, { done: !todo.done })}
                className="relative size-5 shrink-0 cursor-pointer rounded-full border-2 border-ink/30 bg-white transition hover:scale-115 hover:border-ink/70 disabled:cursor-default disabled:hover:scale-100 disabled:hover:border-ink/30"
              >
                {/* A tick drawn in pen, overshooting the circle a little. */}
                {todo.done && (
                  <svg viewBox="0 0 20 20" aria-hidden="true" className="absolute -top-1.5 -left-0.5 size-6 overflow-visible">
                    <path
                      d="M3.5 10.5 L8 15.5 L18 2.5"
                      pathLength={1}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="animate-draw fill-none stroke-ink stroke-[2.5] [stroke-dasharray:1] [stroke-dashoffset:1] motion-reduce:animate-none motion-reduce:[stroke-dashoffset:0]"
                    />
                  </svg>
                )}
              </button>
    
              {todo.done ? (
                // Scrolls sideways if it's too long; the strike is drawn across the
                // inner span so it covers all of the text, not just what's showing.
                <span title={todo.text} className="scroll-fade flex min-w-0 text-xl/7 text-pencil">
                  <span className="relative shrink-0 whitespace-nowrap pt-0.5">
                    {todo.text}
                    <span className="wavy-line absolute inset-x-0 top-1/2 h-1.5 animate-strike bg-ink/70 motion-reduce:animate-none" />
                  </span>
                </span>
              ) : (
                <input
                  ref={(el) => {
                    if (el) inputs.current.set(todo.id, el)
                    else inputs.current.delete(todo.id)
                  }}
                  value={todo.text}
                  onChange={(event) => update(todo.id, { text: event.target.value })}
                  onKeyDown={(event) => onKeyDown(event, todo, i)}
                  autoFocus={todo.id === added}
                  placeholder={lineCount === 1 ? 'add a task…' : undefined}
                  aria-label="Task"
                  spellCheck={false}
                  className="min-w-0 flex-1 bg-transparent pt-0.5 text-xl/7 outline-none placeholder:text-pencil/50"
                />
              )}
    
              {/* Nothing to remove from a list that's just one blank line. */}
              {(todo.text || lineCount > 1) && (
                <button
                  type="button"
                  aria-label={todo.text ? `Remove ${todo.text}` : 'Remove this line'}
                  onClick={() => remove(todo.id)}
                  className="ml-auto flex h-7 w-5 shrink-0 cursor-pointer items-center justify-center text-pencil opacity-0 transition group-hover:opacity-60 hover:text-coral hover:opacity-100! focus-visible:opacity-100 [@media(hover:none)]:opacity-40"
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4 fill-none stroke-current stroke-[1.5]" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 4.2 L14 3.8 M6 4 V2.5 H10 V4 M3.5 4.5 L4.6 14 H11.4 L12.5 4.5 M6.5 7 V11.5 M9.5 7 V11.5" />
                  </svg>
                </button>
              )}
            </li>
          ),
        )}
      </ul>
      <div ref={spacer} aria-hidden="true" />
    </div>
  )
}

// Six dots, to pick a line up by.
function Grip() {
  return (
    <svg viewBox="0 0 10 16" aria-hidden="true" className="h-4 fill-current text-pencil">
      {[3, 8, 13].flatMap((y) => [2.5, 7.5].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" />))}
    </svg>
  )
}

export default TodoList
