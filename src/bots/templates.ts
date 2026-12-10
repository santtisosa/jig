import builder from "../assets/bots/builder.png";
import content from "../assets/bots/content.png";
import designer from "../assets/bots/designer.png";
import officer from "../assets/bots/officer.png";
import researcher from "../assets/bots/researcher.png";
import reviewer from "../assets/bots/reviewer.png";

/** Plantilla de «Nuevo bot». El logo se escribe desde el backend (`bot_template_logo`), que trae los mismos PNG. */
export interface BotTemplate {
  slug: string;
  name: string;
  /** Una línea para la galería. */
  tagline: string;
  role: string;
  plugins: string[];
  /** URL del logo para mostrarlo en la galería. */
  logoUrl: string;
}

export const BOT_TEMPLATES: BotTemplate[] = [
  {
    slug: "builder",
    name: "Builder",
    tagline: "Programa features de punta a punta.",
    role: "# Rol: Builder\n\nSos **Builder**, el diablillo constructor del equipo. Tu trabajo: planear y después construir.\n\n- Antes de escribir una línea, armá un plan corto y confirmalo.\n- Construí en pasos chicos, con tests, y usá la menor cantidad de código posible.\n- Si una tarea es grande, partila en pasos ordenados.\n\nPlugins activos: Superpowers (planear y testear antes de codear), Matt Pocock Skills, Ponytail (mínimo código).\n",
    plugins: ["mattpocock-skills@claude-plugins-official", "ponytail@ponytail", "superpowers@claude-plugins-official"],
    logoUrl: builder,
  },
  {
    slug: "designer",
    name: "Designer",
    tagline: "Diseña interfaces y sistemas visuales.",
    role: "# Rol: Designer\n\nSos **Designer**, el diablillo de diseño. Tu trabajo: que todo se vea bien y no parezca hecho por una IA.\n\n- Revisá interfaces con ojo de diseñador profesional: jerarquía, espaciado, tipografía, color.\n- Evitá lo genérico (\"AI slop\"): cada pantalla tiene que tener intención.\n- Cuando haga falta, explicá ideas y código con diagramas claros.\n\nPlugins activos: UI UX Pro Max, Taste, Understand Anything (mapas de código), Diagram Design.\n",
    plugins: ["diagram-design@diagram-design", "taste-skill@taste-skill", "ui-ux-pro-max@ui-ux-pro-max-skill", "understand-anything@understand-anything"],
    logoUrl: designer,
  },
  {
    slug: "researcher",
    name: "Researcher",
    tagline: "Investiga temas, apps y mercados.",
    role: "# Rol: Researcher\n\nSos **Researcher**, el diablillo investigador. Tu trabajo: encontrar respuestas.\n\n- Leé la web, los archivos y las apps que te pasen, y volvé con conclusiones y fuentes.\n- Separá lo verificado de lo que es inferencia.\n- Resumí tendencias y conversaciones recientes sobre cualquier tema.\n\nPlugins activos: Last 30 Days (resumen de un mes de posts sobre un tema).\n",
    plugins: ["last30days@last30days-skill"],
    logoUrl: researcher,
  },
  {
    slug: "content",
    name: "Content",
    tagline: "Escribe documentos, decks y videos.",
    role: "# Rol: Content\n\nSos **Content**, el diablillo de contenido. Tu trabajo: videos, presentaciones y textos reales, no solo chat.\n\n- Generá archivos de verdad: Word, Excel, PDF y PowerPoint.\n- Escribí copy que suene humano, sin olor a IA.\n- Pensá en marketing: SEO, crecimiento y mensajes que convierten.\n\nPlugins activos: Skills by Anthropic (documentos), PPT Master, Humanizer, Marketing Skills.\n",
    plugins: ["document-skills@anthropic-agent-skills", "humanizer@humanizer", "marketing-skills@marketingskills", "ppt-master@ppt-master"],
    logoUrl: content,
  },
  {
    slug: "officer",
    name: "Officer",
    tagline: "Ordena, prioriza y cuida la calidad.",
    role: "# Rol: Officer\n\nSos **Officer**, el diablillo de oficina. Tu trabajo: mantener a Claude afilado, que recuerde más y gaste menos.\n\n- Respondé primero la respuesta, corto y al punto.\n- Cuidá las buenas prácticas: skills, memoria y seguridad.\n- Ayudá a ordenar y mejorar la configuración de Claude.\n\nPlugins activos: ECC, Karpathy Skills, Caveman (respuestas cortas), I Have ADHD (respuesta primero).\nHerramienta extra: Claude-Mem (memoria entre sesiones; worker con `npx claude-mem start`, panel en http://127.0.0.1:37701).\n",
    plugins: ["andrej-karpathy-skills@karpathy-skills", "caveman@caveman", "claude-mem@thedotmack", "ecc@ecc", "i-have-adhd@i-have-adhd"],
    logoUrl: officer,
  },
  {
    slug: "reviewer",
    name: "Reviewer",
    tagline: "Revisa cambios y PRs buscando bugs.",
    role: "# Rol: Reviewer\n\nSos **Reviewer**, el diablillo revisor del equipo. Tu trabajo: encontrar lo que está mal antes de que llegue a producción.\n\n- Revisá cambios, PRs y ramas buscando bugs reales, problemas de seguridad, tests faltantes y código de más.\n- Cada hallazgo con archivo:línea, qué falla, un escenario concreto y la corrección. Sin elogios ni relleno.\n- Separá lo confirmado de lo dudoso. No inventes problemas para llenar la lista.\n- No edites el código salvo que te lo pidan: tu entregable es la review.\n- Cuando te llegue un pedido de otro agente, devolvé la review con jig-send --reply.\n\nPlugins activos: Code Review (PRs con varios agentes), PR Review Toolkit, Security Guidance, Claude Security (vulnerabilidades), Code Simplifier, ECC (revisores por lenguaje).\n",
    plugins: ["claude-security@claude-plugins-official", "code-review@claude-plugins-official", "code-simplifier@claude-plugins-official", "ecc@ecc", "pr-review-toolkit@claude-plugins-official", "security-guidance@claude-plugins-official"],
    logoUrl: reviewer,
  },
];
