//! Which microphone and speaker the app is using, for the microphone check.
//! On Linux the app opens ALSA's "default", which PipeWire (or PulseAudio)
//! routes to the system's chosen devices; their real names come from wpctl.

use cpal::traits::{DeviceTrait, HostTrait};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevices {
    /// The microphone listening uses; None if there is none.
    pub microphone: Option<String>,
    /// Where the app's sounds and voice go.
    pub speaker: Option<String>,
}

fn name(device: Option<cpal::Device>) -> Option<String> {
    device
        .and_then(|d| d.description().ok())
        .map(|d| d.name().to_string())
}

/// ALSA's names for "whatever the system chose", which say nothing to a person.
fn is_generic(name: &str) -> bool {
    name.starts_with("Default") || name.contains("PipeWire") || name.contains("PulseAudio")
}

/// `node.description` from `wpctl inspect` output.
pub fn description_from_wpctl(output: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let rest = line
            .trim()
            .trim_start_matches('*')
            .trim()
            .strip_prefix("node.description")?;
        let value = rest.trim().strip_prefix('=')?.trim();
        Some(value.trim_matches('"').to_string()).filter(|v| !v.is_empty())
    })
}

#[cfg(target_os = "linux")]
fn pipewire_name(target: &str) -> Option<String> {
    let out = std::process::Command::new("wpctl")
        .args(["inspect", target])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    description_from_wpctl(&String::from_utf8_lossy(&out.stdout))
}

pub fn current() -> AudioDevices {
    let host = cpal::default_host();
    let mut microphone = name(host.default_input_device());
    let mut speaker = name(host.default_output_device());
    #[cfg(target_os = "linux")]
    {
        if microphone.as_deref().is_some_and(is_generic) {
            microphone = pipewire_name("@DEFAULT_AUDIO_SOURCE@").or(microphone);
        }
        if speaker.as_deref().is_some_and(is_generic) {
            speaker = pipewire_name("@DEFAULT_AUDIO_SINK@").or(speaker);
        }
    }
    AudioDevices {
        microphone,
        speaker,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_device_name_pipewire_gives() {
        let out = "id 55, type PipeWire:Interface:Node\n    alsa.card = \"2\"\n  * node.description = \"Brio 100 Mono\"\n  * node.name = \"alsa_input.usb-046d_Brio_100\"\n    node.nick = \"Brio 100\"\n";
        assert_eq!(
            description_from_wpctl(out).as_deref(),
            Some("Brio 100 Mono")
        );
        assert_eq!(description_from_wpctl("node.description = \"\"\n"), None);
        assert_eq!(description_from_wpctl("nothing here"), None);
    }

    #[test]
    fn alsa_default_names_are_replaced_real_names_are_kept() {
        assert!(is_generic("Default Audio Device"));
        assert!(is_generic(
            "Default ALSA Output (currently PipeWire Media Server)"
        ));
        assert!(is_generic("PipeWire Sound Server"));
        assert!(!is_generic("Brio 100, USB Audio"));
        assert!(!is_generic("Microphone (Realtek(R) Audio)"));
    }
}
