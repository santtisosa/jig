//! Importador único: `~/.warp/launch_configurations/proyectos.yaml` → `Config`.
//! Solo corre cuando todavía no existe `proyectos.toml`.
use serde::Deserialize;

use crate::config::{Config, Group, Project};

#[derive(Deserialize)]
struct WarpConfig {
    windows: Vec<WarpWindow>,
}

#[derive(Deserialize)]
struct WarpWindow {
    #[serde(default)]
    tab_groups: Vec<WarpGroup>,
    #[serde(default)]
    tabs: Vec<WarpTab>,
}

#[derive(Deserialize)]
struct WarpGroup {
    name: String,
    color: String,
}

#[derive(Deserialize)]
struct WarpTab {
    title: String,
    /// Índice dentro de `tab_groups`, no un nombre.
    group: Option<usize>,
    color: Option<String>,
    layout: WarpPane,
}

/// Un pane es una hoja (`cwd` + `commands`) o un split con `panes` anidados.
#[derive(Deserialize)]
struct WarpPane {
    cwd: Option<String>,
    #[serde(default)]
    is_focused: bool,
    #[serde(default)]
    commands: Vec<WarpCommand>,
    #[serde(default)]
    panes: Vec<WarpPane>,
}

#[derive(Deserialize)]
struct WarpCommand {
    exec: String,
}

/// Aplana el árbol de splits a la lista de hojas, en orden.
fn leaves(pane: &WarpPane) -> Vec<&WarpPane> {
    if pane.panes.is_empty() {
        return vec![pane];
    }
    pane.panes.iter().flat_map(leaves).collect()
}

fn command_of(pane: &WarpPane) -> String {
    pane.commands
        .iter()
        .map(|c| c.exec.as_str())
        .collect::<Vec<_>>()
        .join(" && ")
}

/// Qué panes de Warp NO pasan a `extra_panes`: se descartan `lazygit` y `git-resumen`, porque el panel Cambios de
/// Jig los reemplaza. Todo lo demás (ej. `./factory ...`) queda como terminal extra.
fn is_replaced_by_jig(command: &str) -> bool {
    let program = command.split_whitespace().next().unwrap_or("");
    let name = program.rsplit('/').next().unwrap_or(program);
    command.trim().is_empty() || matches!(name, "lazygit" | "git-resumen")
}

fn tab_to_project(tab: &WarpTab, groups: &[WarpGroup]) -> Result<Project, String> {
    let all = leaves(&tab.layout);
    // El pane enfocado es el principal (el de claude); si ninguno lo está, el primero.
    let main_idx = all.iter().position(|p| p.is_focused).unwrap_or(0);
    let main = all[main_idx];
    let path = main
        .cwd
        .clone()
        .ok_or_else(|| format!("la pestaña '{}' no tiene cwd", tab.title))?;
    let extra_panes = all
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != main_idx)
        .map(|(_, p)| command_of(p))
        .filter(|c| !is_replaced_by_jig(c))
        .collect();
    let command = command_of(main);
    // `codex` no es un comando propio: es el otro agente. Guardado como comando, volver a Claude lo abriría.
    let is_codex = command == "codex";
    Ok(Project {
        name: tab.title.clone(),
        group: tab
            .group
            .and_then(|i| groups.get(i))
            .map(|g| g.name.clone()),
        path,
        color: tab.color.clone(),
        command: (!command.is_empty() && command != "claude" && !is_codex).then_some(command),
        extra_panes,
        agent: is_codex.then(|| "codex".to_string()),
        bot: false,
        icon: None,
        avatar: None,
    })
}

pub fn import(yaml: &str) -> Result<Config, String> {
    let warp: WarpConfig =
        serde_yaml::from_str(yaml).map_err(|e| format!("YAML de Warp inválido: {e}"))?;
    let mut config = Config::default();
    for window in &warp.windows {
        config
            .groups
            .extend(window.tab_groups.iter().map(|g| Group {
                name: g.name.clone(),
                color: g.color.clone(),
            }));
        for tab in &window.tabs {
            config
                .projects
                .push(tab_to_project(tab, &window.tab_groups)?);
        }
    }
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = r#"
name: demo
windows:
  - tab_groups:
      - name: Work
        color: yellow
    tabs:
      - title: Api
        group: 0
        color: red
        layout:
          split_direction: horizontal
          panes:
            - cwd: /tmp/api
              is_focused: true
              commands:
                - exec: claude
            - split_direction: vertical
              panes:
                - cwd: /tmp/api
                  commands:
                    - exec: ./run web & ./run worker
                - cwd: /tmp/api
                  commands:
                    - exec: lazygit
      - title: Solo
        color: white
        layout:
          cwd: "/tmp/con espacio/ñandú"
          is_focused: true
          commands:
            - exec: claude
"#;

    #[test]
    fn imports_nested_and_leaf_layouts() {
        let config = import(FIXTURE).unwrap();
        assert_eq!(config.groups.len(), 1);
        let api = &config.projects[0];
        assert_eq!(api.group.as_deref(), Some("Work"));
        assert_eq!(api.path, "/tmp/api");
        assert_eq!(api.command, None);
        assert_eq!(api.extra_panes, vec!["./run web & ./run worker"]);
        let solo = &config.projects[1];
        assert_eq!(solo.group, None);
        assert_eq!(solo.path, "/tmp/con espacio/ñandú");
        assert!(solo.extra_panes.is_empty());
        assert_eq!(solo.agent, None);
    }

    #[test]
    fn a_codex_pane_becomes_a_codex_project() {
        let config = import(&FIXTURE.replace("exec: claude", "exec: codex")).unwrap();
        for project in &config.projects {
            assert_eq!((project.agent.as_deref(), project.command.as_deref()), (Some("codex"), None));
        }
    }

    #[test]
    fn drops_panes_jig_replaces() {
        assert!(is_replaced_by_jig("lazygit"));
        assert!(is_replaced_by_jig("/Users/x/.local/bin/git-resumen"));
        assert!(!is_replaced_by_jig("./factory run"));
    }
}
