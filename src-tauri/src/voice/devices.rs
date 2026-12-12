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
#[cfg(any(target_os = "linux", test))]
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

/// On Linux, a generic ALSA name is replaced by the device PipeWire chose
/// (`target`: its default source or sink); elsewhere the name stays.
fn person_readable(found: Option<String>, target: &str) -> Option<String> {
    #[cfg(target_os = "linux")]
    if found.as_deref().is_some_and(is_generic) {
        return pipewire_name(target).or(found);
    }
    let _ = target;
    found
}

/// The audio host of the blindfold voice: on Linux ALSA, whose "default"
/// PipeWire (or PulseAudio) routes to the system's chosen devices. The
/// `talk` crate turns on cpal's PulseAudio host for calls (named devices to
/// choose from), and cpal's `default_host` would then pick it here too; this
/// keeps listening and speaking on the path they were built and tested on.
pub fn host() -> cpal::Host {
    #[cfg(target_os = "linux")]
    if let Ok(alsa) = cpal::host_from_id(cpal::HostId::Alsa) {
        return alsa;
    }
    cpal::default_host()
}

pub fn current() -> AudioDevices {
    let host = host();
    AudioDevices {
        microphone: person_readable(name(host.default_input_device()), "@DEFAULT_AUDIO_SOURCE@"),
        speaker: person_readable(name(host.default_output_device()), "@DEFAULT_AUDIO_SINK@"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blindfold_voice_stays_on_alsa_on_linux() {
        let id = host().id();
        #[cfg(target_os = "linux")]
        assert_eq!(id, cpal::HostId::Alsa);
        #[cfg(not(target_os = "linux"))]
        assert_eq!(id, cpal::default_host().id());
    }

    #[test]
    fn reads_the_device_name_pipewire_gives() {
        let out = "id 55, type PipeWire:Interface:Node\n    alsa.card = \"2\"\n  * node.description = \"USB Webcam Mono\"\n  * node.name = \"alsa_input.usb-webcam\"\n    node.nick = \"USB Webcam\"\n";
        assert_eq!(
            description_from_wpctl(out).as_deref(),
            Some("USB Webcam Mono")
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
        assert!(!is_generic("USB Webcam, USB Audio"));
        assert!(!is_generic("Microphone (Realtek(R) Audio)"));
    }

    /// ALSA calls both "Default ALSA Output (currently PipeWire Media
    /// Server)"; the names shown are the ones the sound server gives the
    /// devices it routes to (scripts/virtual-audio.mjs names them).
    #[cfg(target_os = "linux")]
    #[test]
    fn the_devices_are_named_as_the_sound_server_names_them() {
        let Some(_audio) = crate::voice::testing::virtual_audio() else {
            return; // needs the virtual devices
        };
        assert_eq!(
            current(),
            AudioDevices {
                microphone: Some("8th Rank test microphone".into()),
                speaker: Some("8th Rank test speaker".into()),
            }
        );
    }
}
