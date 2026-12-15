import * as esbuild from 'esbuild';

let cachedReactBundleJs: string | null = null;
let reactBundlePromise: Promise<string> | null = null;
let cachedImportMapHtml: string | null = null;

export async function getBundledReactRuntimeJs(): Promise<string> {
  if (cachedReactBundleJs) return cachedReactBundleJs;
  if (reactBundlePromise) return reactBundlePromise;

  reactBundlePromise = esbuild
    .build({
      stdin: {
        contents: `
          import * as ReactNS from 'react';
          import * as ReactDOMNS from 'react-dom';
          import * as ReactDOMClientNS from 'react-dom/client';
          import * as JsxRuntimeNS from 'react/jsx-runtime';
          export const React = ReactNS;
          export const ReactDOM = ReactDOMNS;
          export const ReactDOMClient = ReactDOMClientNS;
          export const JsxRuntime = JsxRuntimeNS;
        `,
        resolveDir: process.cwd(),
        loader: 'js',
      },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      minify: true,
      write: false,
      define: {
        'process.env.NODE_ENV': '"production"',
      },
    })
    .then((result) => {
      const code = result.outputFiles?.[0]?.text || '';
      if (!code) {
        throw new Error('Gagal membangun bundle runtime React browser.');
      }
      cachedReactBundleJs = code;
      return code;
    })
    .finally(() => {
      reactBundlePromise = null;
    });

  return reactBundlePromise;
}

function toJsDataUrl(jsCode: string): string {
  return `data:text/javascript;base64,${Buffer.from(jsCode, 'utf8').toString('base64')}`;
}

export async function getRemotionImportMapHtml(): Promise<string> {
  if (cachedImportMapHtml) return cachedImportMapHtml;

  const bundleJs = await getBundledReactRuntimeJs();
  const bundleDataUrl = toJsDataUrl(bundleJs);
  const bundleRef = JSON.stringify(bundleDataUrl);

  const reactShimUrl = toJsDataUrl(`
    import { React as R } from ${bundleRef};
    if (typeof window !== 'undefined' && !window.React) window.React = R;
    export default R;
    export const {
      Activity, Children, Component, Fragment, Profiler, PureComponent, StrictMode, Suspense,
      ViewTransition, __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,
      __COMPILER_RUNTIME, act, addTransitionType, cache, cacheSignal, captureOwnerStack,
      cloneElement, createContext, createElement, createRef, forwardRef, isValidElement,
      lazy, memo, startTransition, unstable_useCacheRefresh, use, useActionState,
      useCallback, useContext, useDebugValue, useDeferredValue, useEffect, useEffectEvent,
      useId, useImperativeHandle, useInsertionEffect, useLayoutEffect, useMemo,
      useOptimistic, useReducer, useRef, useState, useSyncExternalStore, useTransition, version
    } = R;
  `);

  const jsxRuntimeUrl = toJsDataUrl(`
    import { JsxRuntime as J } from ${bundleRef};
    export const { Fragment, jsx, jsxs } = J;
    export const jsxDEV = J.jsx;
    export default J;
  `);

  const reactDomUrl = toJsDataUrl(`
    import { ReactDOM as D } from ${bundleRef};
    export default D;
    export const {
      __DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, browser,
      createPortal, flushSync, preconnect, prefetchDNS, preinit, preinitModule,
      preload, preloadModule, requestFormReset, unstable_batchedUpdates,
      useFormState, useFormStatus, version
    } = D;
  `);

  const reactDomClientUrl = toJsDataUrl(`
    import { ReactDOMClient as C } from ${bundleRef};
    export default C;
    export const { createRoot, hydrateRoot, version } = C;
  `);

  const remotionShimUrl = toJsDataUrl(REMOTION_BROWSER_SHIM_SOURCE);

  const importMap = {
    imports: {
      react: reactShimUrl,
      'react/jsx-runtime': jsxRuntimeUrl,
      'react/jsx-dev-runtime': jsxRuntimeUrl,
      'react-dom': reactDomUrl,
      'react-dom/client': reactDomClientUrl,
      remotion: remotionShimUrl,
    },
  };

  cachedImportMapHtml = `<script type="importmap">${JSON.stringify(importMap)}</script>`;
  return cachedImportMapHtml;
}

export function looksLikeRemotionOrReactCode(code: string): boolean {
  if (
    /\bfrom\s+['"](?:remotion|@remotion\/[^'"]+|react|react-dom(?:\/client)?)['"]/.test(code) ||
    /\b(?:useCurrentFrame|useVideoConfig|AbsoluteFill|registerRoot|interpolateColors)\b/.test(code) ||
    /<(?:AbsoluteFill|Composition|Still|Sequence|Series\.Sequence|Loop|Freeze)\b/.test(code)
  ) {
    return true;
  }
  return false;
}

export function looksLikeTsOrJsxCode(code: string): boolean {
  if (looksLikeRemotionOrReactCode(code)) return true;
  // Detect JSX elements inside JS code (not plain HTML starting with <div/<!doctype)
  const trimmed = code.trim();
  const startsAsHtml =
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed) ||
    /^<(?:div|section|main|svg|canvas|style|body|h[1-6]|p|table|ul)[\s>]/i.test(trimmed);
  if (startsAsHtml) return false;

  if (/(?:return\s*\(?\s*<|=>\s*\(?\s*<|<[A-Z][A-Za-z0-9.]*(?:\s|\/?>)|<>[\s\S]*<\/>)/.test(code)) {
    return true;
  }
  if (
    /(?:^|\n)\s*(?:export\s+)?(?:interface|type)\s+[A-Za-z_$][\w$]*\s*(?:=|\{|<)/.test(code) ||
    /:\s*(?:React\.FC|FC|string|number|boolean|void|unknown|any)(?:\s*[=,);>]|\[)/.test(code) ||
    /\bas\s+(?:const|string|number|boolean|any|unknown)\b/.test(code)
  ) {
    return true;
  }
  return false;
}

export async function transpileTsxToEsm(code: string): Promise<string> {
  try {
    const res = await esbuild.transform(code, {
      loader: 'tsx',
      format: 'esm',
      target: 'es2022',
      jsx: 'automatic',
      jsxImportSource: 'react',
    });
    return res.code;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`TSX/JSX Syntax Error: ${msg}`);
  }
}

export const REMOTION_BROWSER_SHIM_SOURCE = `
import React, { createContext, useContext, forwardRef, Children, cloneElement, isValidElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

const FrameContext = createContext(0);
const VideoConfigContext = createContext({
  fps: 24,
  width: 720,
  height: 720,
  durationInFrames: 96,
  id: 'BaxDevComp',
  defaultProps: {},
});

const registeredCompositions = [];
let registeredRootComponent = null;
const pendingDelayHandles = new Set();
let delaySeq = 0;

export function registerRoot(Comp) {
  registeredRootComponent = Comp;
  window.__baxdevRemotionRoot = Comp;
}

export function getInputProps() {
  return window.__baxdevRemotionProps || {};
}

export function staticFile(p) {
  return String(p || '');
}

export function delayRender(label) {
  const id = ++delaySeq;
  pendingDelayHandles.add(id);
  return id;
}

export function continueRender(handle) {
  pendingDelayHandles.delete(handle);
}

export function cancelRender(err) {
  window.__baxdevError = err instanceof Error ? err.message : String(err || 'Render cancelled');
}

export function useCurrentFrame() {
  return useContext(FrameContext);
}

export function useVideoConfig() {
  return useContext(VideoConfigContext);
}

export const AbsoluteFill = forwardRef(function AbsoluteFill({ style, children, ...rest }, ref) {
  return React.createElement(
    'div',
    {
      ref,
      ...rest,
      style: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        ...style,
      },
    },
    children,
  );
});

export function Sequence({ from = 0, durationInFrames = Infinity, layout = 'absolute-fill', style, className, children }) {
  const parentFrame = useCurrentFrame();
  const start = Number.isFinite(from) ? Math.floor(from) : 0;
  const dur = Number.isFinite(durationInFrames) ? durationInFrames : Infinity;
  if (parentFrame < start || parentFrame >= start + dur) {
    return null;
  }
  const shifted = parentFrame - start;
  const inner =
    layout === 'none'
      ? children
      : React.createElement(AbsoluteFill, { style, className }, children);
  return React.createElement(FrameContext.Provider, { value: shifted }, inner);
}

export function Loop({ durationInFrames, times = Infinity, layout = 'absolute-fill', style, className, children }) {
  const parentFrame = useCurrentFrame();
  const dur = Math.max(1, Math.floor(durationInFrames || 1));
  if (Number.isFinite(times) && parentFrame >= dur * times) {
    return null;
  }
  const looped = ((parentFrame % dur) + dur) % dur;
  const inner =
    layout === 'none'
      ? children
      : React.createElement(AbsoluteFill, { style, className }, children);
  return React.createElement(FrameContext.Provider, { value: looped }, inner);
}

export function Freeze({ frame, active = true, children }) {
  const parentFrame = useCurrentFrame();
  const value = active ? Number(frame || 0) : parentFrame;
  return React.createElement(FrameContext.Provider, { value }, children);
}

export function Series({ children }) {
  const items = Children.toArray(children);
  let cursor = 0;
  const rendered = [];
  for (let i = 0; i < items.length; i++) {
    const child = items[i];
    if (!isValidElement(child)) continue;
    const props = child.props || {};
    const offset = Number(props.offset || 0);
    const from = Math.max(0, cursor + offset);
    const dur = Number.isFinite(props.durationInFrames) ? Number(props.durationInFrames) : 30;
    cursor = from + dur;
    rendered.push(
      React.createElement(
        Sequence,
        {
          key: child.key || i,
          from,
          durationInFrames: dur,
          layout: props.layout ?? 'absolute-fill',
          style: props.style,
          className: props.className,
        },
        props.children,
      ),
    );
  }
  return React.createElement(React.Fragment, null, ...rendered);
}

Series.Sequence = function SeriesSequence({ children }) {
  return React.createElement(React.Fragment, null, children);
};

export function Composition(props) {
  const exists = registeredCompositions.find((c) => c.id === props.id);
  if (!exists && props.component) {
    registeredCompositions.push({
      id: props.id || 'Main',
      component: props.component,
      durationInFrames: Number(props.durationInFrames || 96),
      fps: Number(props.fps || 24),
      width: Number(props.width || 720),
      height: Number(props.height || 720),
      defaultProps: props.defaultProps || {},
      isStill: false,
    });
  }
  return null;
}

export function Still(props) {
  const exists = registeredCompositions.find((c) => c.id === props.id);
  if (!exists && props.component) {
    registeredCompositions.push({
      id: props.id || 'Still',
      component: props.component,
      durationInFrames: 1,
      fps: 24,
      width: Number(props.width || 720),
      height: Number(props.height || 720),
      defaultProps: props.defaultProps || {},
      isStill: true,
    });
  }
  return null;
}

export const Img = forwardRef(function Img({ crossOrigin, ...props }, ref) {
  return React.createElement('img', { ref, ...props });
});

export function IFrame(props) {
  return React.createElement('iframe', props);
}

export function Video(props) {
  return React.createElement('video', { muted: true, ...props });
}

export const OffthreadVideo = Video;
export function Audio() {
  return null;
}

function createCubicBezier(x1, y1, x2, y2) {
  return function (t) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let u = t;
    for (let i = 0; i < 8; i++) {
      const inv = 1 - u;
      const x = 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u - t;
      const dx = 3 * inv * inv * x1 + 6 * inv * u * (x2 - x1) + 3 * u * u * (1 - x2);
      if (Math.abs(dx) < 1e-6) break;
      u = Math.min(1, Math.max(0, u - x / dx));
    }
    const inv = 1 - u;
    return 3 * inv * inv * u * y1 + 3 * inv * u * u * y2 + u * u * u;
  };
}

export const Easing = {
  linear: (t) => t,
  ease: createCubicBezier(0.25, 0.1, 0.25, 1),
  quad: (t) => t * t,
  cubic: (t) => t * t * t,
  poly: (n) => (t) => Math.pow(t, n),
  sin: (t) => 1 - Math.cos((t * Math.PI) / 2),
  circle: (t) => 1 - Math.sqrt(Math.max(0, 1 - t * t)),
  exp: (t) => (t === 0 ? 0 : Math.pow(2, 10 * (t - 1))),
  elastic: (bounciness = 1) => {
    const p = bounciness * Math.PI;
    return (t) => 1 - Math.pow(Math.cos((t * Math.PI) / 2), 3) * Math.cos(t * p);
  },
  back: (s = 1.70158) => (t) => t * t * ((s + 1) * t - s),
  bounce: (t) => {
    if (t < 1 / 2.75) return 7.5625 * t * t;
    if (t < 2 / 2.75) { const u = t - 1.5 / 2.75; return 7.5625 * u * u + 0.75; }
    if (t < 2.5 / 2.75) { const u = t - 2.25 / 2.75; return 7.5625 * u * u + 0.9375; }
    const u = t - 2.625 / 2.75; return 7.5625 * u * u + 0.984375;
  },
  bezier: createCubicBezier,
  in: (easing) => easing,
  out: (easing) => (t) => 1 - easing(1 - t),
  inOut: (easing) => (t) => t < 0.5 ? easing(t * 2) / 2 : 1 - easing((1 - t) * 2) / 2,
};

export function interpolate(input, inputRange, outputRange, options = {}) {
  if (!Array.isArray(inputRange) || !Array.isArray(outputRange) || inputRange.length < 2 || inputRange.length !== outputRange.length) {
    throw new Error('interpolate: inputRange and outputRange must have matching length >= 2');
  }
  const { extrapolateLeft = 'extend', extrapolateRight = 'extend', easing = Easing.linear } = options || {};

  let idx = 0;
  for (let i = 1; i < inputRange.length - 1; i++) {
    if (input >= inputRange[i]) idx = i;
  }
  const inMin = inputRange[idx];
  const inMax = inputRange[idx + 1];
  const outMin = outputRange[idx];
  const outMax = outputRange[idx + 1];

  if (inMin === inMax) {
    return input <= inMin ? outMin : outMax;
  }

  if (input < inputRange[0]) {
    if (extrapolateLeft === 'clamp') return outputRange[0];
    if (extrapolateLeft === 'identity') return input;
  }
  if (input > inputRange[inputRange.length - 1]) {
    if (extrapolateRight === 'clamp') return outputRange[outputRange.length - 1];
    if (extrapolateRight === 'identity') return input;
  }

  let t = (input - inMin) / (inMax - inMin);
  if (t >= 0 && t <= 1) {
    t = easing(t);
  }
  return outMin + t * (outMax - outMin);
}

function parseColorRgba(str) {
  const s = String(str || '').trim();
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      hex = hex.split('').map((c) => c + c).join('');
    }
    if (hex.length === 6) hex += 'ff';
    const num = parseInt(hex, 16);
    if (!Number.isNaN(num)) {
      return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, (num & 255) / 255];
    }
  }
  const m = s.match(/rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)/i);
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
  }
  return [0, 0, 0, 1];
}

export function interpolateColors(input, inputRange, outputRange) {
  const clamped = Math.max(inputRange[0], Math.min(inputRange[inputRange.length - 1], input));
  const parsed = outputRange.map(parseColorRgba);
  const r = Math.round(interpolate(clamped, inputRange, parsed.map((c) => c[0]), { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
  const g = Math.round(interpolate(clamped, inputRange, parsed.map((c) => c[1]), { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
  const b = Math.round(interpolate(clamped, inputRange, parsed.map((c) => c[2]), { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
  const a = interpolate(clamped, inputRange, parsed.map((c) => c[3]), { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return \`rgba(\${r}, \${g}, \${b}, \${a.toFixed(3)})\`;
}

function simulateSpringRaw({ frame, fps = 30, config = {} }) {
  const { damping = 10, mass = 1, stiffness = 100, overshootClamping = false } = config || {};
  if (frame <= 0) return 0;
  const subSteps = 4;
  const dt = 1 / (fps * subSteps);
  let x = 0;
  let v = 0;
  const steps = Math.round(frame * subSteps);
  for (let i = 0; i < steps; i++) {
    const fSpring = -stiffness * (x - 1);
    const fDamp = -damping * v;
    const a = (fSpring + fDamp) / Math.max(0.001, mass);
    v += a * dt;
    x += v * dt;
    if (overshootClamping && x > 1) {
      x = 1;
      v = 0;
    }
  }
  return x;
}

export function measureSpring({ fps = 30, config = {}, threshold = 0.005 }) {
  const { damping = 10, mass = 1, stiffness = 100, overshootClamping = false } = config || {};
  const subSteps = 4;
  const dt = 1 / (fps * subSteps);
  let x = 0;
  let v = 0;
  let settled = 0;
  const maxFrames = Math.ceil(fps * 15);
  for (let f = 1; f <= maxFrames; f++) {
    for (let s = 0; s < subSteps; s++) {
      const a = (-stiffness * (x - 1) - damping * v) / Math.max(0.001, mass);
      v += a * dt;
      x += v * dt;
      if (overshootClamping && x > 1) { x = 1; v = 0; }
    }
    if (Math.abs(1 - x) <= threshold && Math.abs(v) <= threshold) {
      settled += 1;
      if (settled >= 3) return f;
    } else {
      settled = 0;
    }
  }
  return maxFrames;
}

export function spring({ frame, fps = 30, from = 0, to = 1, config = {}, durationInFrames, delay = 0, reverse = false }) {
  const adjFrame = frame - delay;
  if (adjFrame <= 0) return reverse ? to : from;
  let effectiveFrame = adjFrame;
  if (durationInFrames && durationInFrames > 0) {
    const natural = measureSpring({ fps, config });
    effectiveFrame = (adjFrame / durationInFrames) * natural;
  }
  let val = simulateSpringRaw({ frame: effectiveFrame, fps, config });
  if (reverse) val = 1 - val;
  return from + val * (to - from);
}

export function random(seed) {
  const str = String(seed ?? 'remotion');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h += h << 13;
  h ^= h >>> 7;
  h += h << 3;
  h ^= h >>> 17;
  h += h << 5;
  return (h >>> 0) / 4294967296;
}

export function __mountBaxdevRemotion({ mod, fallbackWidth, fallbackHeight, fallbackFps, fallbackFrames, autoRootHint }) {
  registeredCompositions.length = 0;

  // Check if Root component was registered via registerRoot(...)
  const rootFn = registeredRootComponent || mod.RemotionRoot || mod.RemotionVideo || null;
  if (typeof rootFn === 'function') {
    try {
      // Dry-evaluate root component inside a temporary hidden container so <Composition>/<Still> register
      const probe = document.createElement('div');
      probe.style.display = 'none';
      document.body.appendChild(probe);
      const r = createRoot(probe);
      flushSync(() => {
        r.render(React.createElement(rootFn));
      });
      r.unmount();
      probe.remove();
    } catch {}
  }

  let comp = null;
  let compConfig = {
    id: 'Main',
    width: fallbackWidth,
    height: fallbackHeight,
    fps: fallbackFps,
    durationInFrames: fallbackFrames,
    defaultProps: {},
    isStill: false,
  };

  if (registeredCompositions.length > 0) {
    const picked = registeredCompositions[0];
    comp = picked.component;
    compConfig = { ...picked };
  } else {
    const preferredNames = ['default', 'RemotionVideo', 'MyVideo', 'MyComposition', 'Main', 'App', 'Video', 'Scene', 'Intro'];
    for (const key of preferredNames) {
      if (typeof mod[key] === 'function') {
        comp = mod[key];
        break;
      }
    }
    if (!comp) {
      for (const [k, v] of Object.entries(mod)) {
        if (typeof v === 'function' && /^[A-Z]/.test(k)) {
          comp = v;
          break;
        }
      }
    }
    if (!comp && typeof autoRootHint === 'function') {
      comp = autoRootHint;
    }
  }

  if (!comp) {
    return null;
  }

  window.__baxdevRemotionMeta = {
    width: compConfig.width,
    height: compConfig.height,
    fps: compConfig.fps,
    durationInFrames: compConfig.durationInFrames,
    isStill: Boolean(compConfig.isStill),
  };

  let mountEl = document.getElementById('remotion-root');
  if (!mountEl) {
    const oldCanvas = document.getElementById('canvas');
    if (oldCanvas) oldCanvas.style.display = 'none';
    mountEl = document.createElement('div');
    mountEl.id = 'remotion-root';
    mountEl.style.position = 'relative';
    mountEl.style.width = '100vw';
    mountEl.style.height = '100vh';
    mountEl.style.overflow = 'hidden';
    document.body.appendChild(mountEl);
  }

  const root = createRoot(mountEl);
  const renderAtFrame = (frameIdx) => {
    flushSync(() => {
      root.render(
        React.createElement(
          VideoConfigContext.Provider,
          { value: compConfig },
          React.createElement(
            FrameContext.Provider,
            { value: frameIdx },
            React.createElement(comp, compConfig.defaultProps || {}),
          ),
        ),
      );
    });
  };

  window.__baxdevWaitPendingDelays = async () => {
    const deadline = Date.now() + 6000;
    while (pendingDelayHandles.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
  };

  renderAtFrame(0);
  window.__baxdevManualStep = true;
  window.__stepBaxdevFrame = (_tSec, idx) => {
    renderAtFrame(typeof idx === 'number' ? idx : 0);
  };
  return compConfig;
}
`;
