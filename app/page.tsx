"use client";

import { useEffect, useState } from "react";

type Access = {
  authenticated: boolean;
  status?: "PENDING" | "APPROVED" | "DENIED" | "DISABLED" | "NONE";
  admin?: boolean;
  user?: { name: string; email: string; role: string };
  pending?: Array<{ id: string; name: string; email: string; requestedAt: number }>;
  signOutUrl?: string | null;
};

export default function Home() {
  const [access, setAccess] = useState<Access | null>(null);
  const [message, setMessage] = useState("");
  const [fullName, setFullName] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  // O evento chega antes de o React montar, por isso é capturado no head e
  // apenas recolhido aqui. O ouvinte extra cobre quem chega depois.
  useEffect(() => {
    if (window.matchMedia("(display-mode: standalone)").matches) return;
    const recolher = () => setInstallPrompt((window as any).__instalarPrompt || null);
    recolher();
    window.addEventListener("instalar-disponivel", recolher);
    return () => window.removeEventListener("instalar-disponivel", recolher);
  }, []);
  const instalarApp = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };
  const refresh = async () => {
    const response = await fetch("/api/me", { credentials: "same-origin" });
    if (response.status === 401) return setAccess({ authenticated: false });
    setAccess(await response.json());
  };
  useEffect(() => { refresh(); }, []);
  // Exigência do Chrome/Edge para oferecer "Instalar": precisa de um service
  // worker registrado, além do manifest.json. Sem cache — só presença.
  useEffect(() => { if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {}); }, []);
  useEffect(() => {
    if (!access?.authenticated || sessionStorage.getItem("hp_access_logged")) return;
    fetch("/api/access/session", { method: "POST", credentials: "same-origin" }).finally(() => sessionStorage.setItem("hp_access_logged", "1"));
  }, [access?.authenticated]);
  const requestAccess = async () => {
    const response = await fetch("/api/access/request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: fullName.trim() }) });
    const body = await response.json().catch(() => ({}));
    // O sucesso já fica evidente pelo botão virar "Solicitação enviada";
    // a mensagem fica reservada para falhas.
    setMessage(response.ok ? "" : (body.error || "Não foi possível enviar a solicitação."));
    await refresh();
  };
  const review = async (id: string, action: "APPROVED" | "DENIED") => {
    await fetch(`/api/admin/access/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
    await refresh();
  };

  if (!access) return <main className="app-loading"><span className="app-loading-spin" aria-label="Carregando" /></main>;
  if (!access.authenticated) return <Gate><h1>Portal de Gestão<br />de Projetos</h1><p>Ambiente protegido para gestão de projetos,<br />melhorias e incidentes.</p><button className="gate-primary" onClick={() => window.location.reload()}>Tentar novamente</button><small>Se o problema persistir, procure o administrador da plataforma.</small></Gate>;
  if (access.status !== "APPROVED") return <Gate><p className="eyebrow">ACESSO RESTRITO</p><h1>Olá, {access.user?.name}</h1><p>{access.status === "DENIED" ? "Sua solicitação não foi aprovada." : access.status === "DISABLED" ? "Seu perfil está desativado." : "Seu acesso ainda está em análise."}</p>{access.status === "PENDING" ? <button className="gate-primary" type="button" disabled>Solicitação enviada</button> : access.status === "NONE" ? <><input className="gate-input" type="text" value={fullName} maxLength={80} placeholder="Digite seu nome completo" aria-label="Nome completo" onChange={event => setFullName(event.target.value)} /><button className="gate-primary" type="button" onClick={requestAccess} disabled={fullName.trim().length < 2}>Solicitar acesso</button></> : null}{message && <small>{message}</small>}{access.signOutUrl ? <a className="gate-link" href={access.signOutUrl}>Sair</a> : null}</Gate>;
  const pending = access.pending || [];
  return <main className="portal-shell"><iframe title="Portal de Projetos Hapvida" src="/plataforma-projetos.html" className="portal-frame" />{access.admin && pending.length > 0 && !dismissed ? <aside className="admin-drawer"><header><b>Solicitações pendentes</b><button aria-label="Fechar aviso" onClick={() => setDismissed(true)}>×</button></header><div className="pending-scroll">{pending.map(item => <div key={item.id}><span>{item.name}<small>{item.email}</small></span><button onClick={() => review(item.id, "APPROVED")}>Aprovar</button><button className="deny" onClick={() => review(item.id, "DENIED")}>Negar</button></div>)}</div></aside> : null}{installPrompt ? <button className="install-app" type="button" onClick={instalarApp}><img src="/hapvida-flor.png" alt="" />Instalar app</button> : null}</main>;
}

function Gate({ children }: { children: React.ReactNode }) {
  return <main className="secure-gate"><section className="gate-card"><img className="gate-logo" src="/hapvida-flor.png" alt="Hapvida" />{children}</section></main>;
}
