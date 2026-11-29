import React, { useEffect, useRef, useState } from 'react';

/* ReactBits 风格组件（本地实现，无外部依赖） */

// 极光背景：漂浮的色斑 + 细颗粒
export function Aurora({ className = '' }) {
  return (
    <div className={`rb-aurora ${className}`} aria-hidden="true">
      <span className="rb-aurora__blob rb-aurora__blob--a" />
      <span className="rb-aurora__blob rb-aurora__blob--b" />
      <span className="rb-aurora__blob rb-aurora__blob--c" />
      <span className="rb-aurora__grain" />
    </div>
  );
}

// 聚光卡片：鼠标跟随的柔光
export function SpotlightCard({ className = '', children, ...rest }) {
  const ref = useRef(null);
  const onMove = (e) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - r.left}px`);
    el.style.setProperty('--my', `${e.clientY - r.top}px`);
  };
  return (
    <div ref={ref} onMouseMove={onMove} className={`rb-spotlight ${className}`} {...rest}>
      {children}
    </div>
  );
}

// 流光文字
export function ShinyText({ children, className = '' }) {
  return <span className={`rb-shiny ${className}`}>{children}</span>;
}

// 渐变文字
export function GradientText({ children, className = '' }) {
  return <span className={`rb-gradient-text ${className}`}>{children}</span>;
}

// 数字滚动
export function AnimatedNumber({ value = 0, duration = 900, className = '' }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let raf;
    const start = performance.now();
    const from = 0;
    const to = Number(value) || 0;
    const tick = (t) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setN(Math.round(from + (to - from) * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <span className={className}>{n}</span>;
}

// 打字机
export function TextType({ text = '', speed = 45, className = '' }) {
  const [out, setOut] = useState('');
  useEffect(() => {
    setOut('');
    let i = 0;
    const id = setInterval(() => {
      i += 1;
      setOut(text.slice(0, i));
      if (i >= text.length) clearInterval(id);
    }, speed);
    return () => clearInterval(id);
  }, [text, speed]);
  return (
    <span className={className}>
      {out}
      <span className="rb-caret" aria-hidden="true" />
    </span>
  );
}

// 入场动画包装
export function AnimatedContent({ children, delay = 0, className = '' }) {
  return (
    <div className={`rb-animated ${className}`} style={{ animationDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

