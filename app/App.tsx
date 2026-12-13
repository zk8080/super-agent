import React, { useEffect, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from './Button.tsx';

type Op = '+' | '-' | '×' | '÷';

type State = {
  display: string;
  acc: number | null;
  op: Op | null;
  overwrite: boolean;
  expr: string;
};

type Action =
  | { type: 'digit'; d: string }
  | { type: 'dot' }
  | { type: 'op'; op: Op }
  | { type: 'eq' }
  | { type: 'clear' }
  | { type: 'back' }
  | { type: 'percent' }
  | { type: 'sign' };

const initial: State = {
  display: '0',
  acc: null,
  op: null,
  overwrite: true,
  expr: '',
};

function formatNum(n: number): string {
  if (!Number.isFinite(n)) return '错误';
  const abs = Math.abs(n);
  if (abs !== 0 && (abs >= 1e12 || abs < 1e-9)) {
    return n.toExponential(6).replace(/\.0+e/, 'e').replace('e+', 'e');
  }
  const text = parseFloat(n.toPrecision(12)).toString();
  return text.length > 14 ? n.toExponential(6) : text;
}

function compute(a: number, b: number, op: Op): number {
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '×':
      return a * b;
    case '÷':
      return b === 0 ? NaN : a / b;
  }
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'clear':
      return initial;

    case 'digit': {
      const { d } = action;
      if (state.display === '错误' || state.overwrite) {
        return { ...state, display: d, overwrite: false };
      }
      if (state.display.replace('-', '').replace('.', '').length >= 12) return state;
      if (state.display === '0') return { ...state, display: d };
      if (state.display === '-0') return { ...state, display: '-' + d };
      return { ...state, display: state.display + d };
    }

    case 'dot': {
      if (state.display === '错误' || state.overwrite) {
        return { ...state, display: '0.', overwrite: false };
      }
      if (state.display.includes('.')) return state;
      return { ...state, display: state.display + '.' };
    }

    case 'sign': {
      if (state.display === '错误') return state;
      if (state.display === '0') return { ...state, display: '-0', overwrite: false };
      if (state.display === '-0') return { ...state, display: '0' };
      if (state.display.startsWith('-')) {
        return { ...state, display: state.display.slice(1) };
      }
      return { ...state, display: '-' + state.display, overwrite: false };
    }

    case 'percent': {
      const current = parseFloat(state.display);
      if (state.display === '错误' || Number.isNaN(current)) return state;
      const value =
        state.acc !== null && state.op ? state.acc * (current / 100) : current / 100;
      const formatted = formatNum(value);
      if (formatted === '错误') {
        return { ...initial, display: '错误', overwrite: true };
      }
      return { ...state, display: formatted, overwrite: true };
    }

    case 'back': {
      if (state.display === '错误' || state.overwrite) {
        return { ...state, display: '0', overwrite: true };
      }
      if (state.display.length <= 1 || (state.display.startsWith('-') && state.display.length <= 2)) {
        return { ...state, display: '0' };
      }
      return { ...state, display: state.display.slice(0, -1) };
    }

    case 'op': {
      const current = parseFloat(state.display);
      if (state.display === '错误' || Number.isNaN(current)) return state;

      if (state.acc !== null && state.op && !state.overwrite) {
        const result = compute(state.acc, current, state.op);
        const formatted = formatNum(result);
        if (formatted === '错误') {
          return { ...initial, display: '错误', overwrite: true };
        }
        return {
          display: formatted,
          acc: result,
          op: action.op,
          overwrite: true,
          expr: `${formatted} ${action.op}`,
        };
      }

      const shown = formatNum(current);
      return {
        ...state,
        display: shown,
        acc: current,
        op: action.op,
        overwrite: true,
        expr: `${shown} ${action.op}`,
      };
    }

    case 'eq': {
      if (state.acc === null || !state.op || state.display === '错误') return state;
      const current = parseFloat(state.display);
      if (Number.isNaN(current)) return state;
      const result = compute(state.acc, current, state.op);
      const formatted = formatNum(result);
      if (formatted === '错误') {
        return { ...initial, display: '错误', expr: '不能除以 0', overwrite: true };
      }
      return {
        display: formatted,
        acc: null,
        op: null,
        overwrite: true,
        expr: `${formatNum(state.acc)} ${state.op} ${formatNum(current)} =`,
      };
    }

    default:
      return state;
  }
}

function App() {
  const [state, dispatch] = useReducer(reducer, initial);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      if (/^[0-9]$/.test(k)) {
        e.preventDefault();
        dispatch({ type: 'digit', d: k });
        return;
      }
      const map: Record<string, Action> = {
        '.': { type: 'dot' },
        '+': { type: 'op', op: '+' },
        '-': { type: 'op', op: '-' },
        '*': { type: 'op', op: '×' },
        '/': { type: 'op', op: '÷' },
        Enter: { type: 'eq' },
        '=': { type: 'eq' },
        Escape: { type: 'clear' },
        Backspace: { type: 'back' },
        '%': { type: 'percent' },
        Delete: { type: 'clear' },
      };
      const action = map[k];
      if (!action) return;
      e.preventDefault();
      dispatch(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main className="page">
      <section className="calc" aria-label="简易计算器">
        <header className="calc-head">
          <span className="eyebrow">Pocket Calc</span>
          <h1>简易计算器</h1>
        </header>

        <div className="screen" aria-live="polite">
          <div className="expr">{state.expr || ' '}</div>
          <div className="value">{state.display}</div>
        </div>

        <div className="keys">
          <Button label="AC" variant="fn" onClick={() => dispatch({ type: 'clear' })} ariaLabel="全部清除" />
          <Button label="⌫" variant="fn" onClick={() => dispatch({ type: 'back' })} ariaLabel="退格" />
          <Button label="%" variant="fn" onClick={() => dispatch({ type: 'percent' })} ariaLabel="百分比" />
          <Button label="÷" variant="op" active={state.op === '÷'} onClick={() => dispatch({ type: 'op', op: '÷' })} />

          <Button label="7" onClick={() => dispatch({ type: 'digit', d: '7' })} />
          <Button label="8" onClick={() => dispatch({ type: 'digit', d: '8' })} />
          <Button label="9" onClick={() => dispatch({ type: 'digit', d: '9' })} />
          <Button label="×" variant="op" active={state.op === '×'} onClick={() => dispatch({ type: 'op', op: '×' })} />

          <Button label="4" onClick={() => dispatch({ type: 'digit', d: '4' })} />
          <Button label="5" onClick={() => dispatch({ type: 'digit', d: '5' })} />
          <Button label="6" onClick={() => dispatch({ type: 'digit', d: '6' })} />
          <Button label="−" variant="op" active={state.op === '-'} onClick={() => dispatch({ type: 'op', op: '-' })} />

          <Button label="1" onClick={() => dispatch({ type: 'digit', d: '1' })} />
          <Button label="2" onClick={() => dispatch({ type: 'digit', d: '2' })} />
          <Button label="3" onClick={() => dispatch({ type: 'digit', d: '3' })} />
          <Button label="+" variant="op" active={state.op === '+'} onClick={() => dispatch({ type: 'op', op: '+' })} />

          <Button label="±" variant="fn" onClick={() => dispatch({ type: 'sign' })} ariaLabel="正负号" />
          <Button label="0" onClick={() => dispatch({ type: 'digit', d: '0' })} />
          <Button label="." onClick={() => dispatch({ type: 'dot' })} ariaLabel="小数点" />
          <Button label="=" variant="eq" onClick={() => dispatch({ type: 'eq' })} ariaLabel="等于" />
        </div>

        <p className="hint">
          键盘：数字与 <kbd>.</kbd>、<kbd>+</kbd> <kbd>-</kbd> <kbd>*</kbd> <kbd>/</kbd>、
          <kbd>Enter</kbd> 等于、<kbd>Backspace</kbd> 退格、<kbd>Esc</kbd> 清除、<kbd>%</kbd> 百分号
        </p>
      </section>
    </main>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
