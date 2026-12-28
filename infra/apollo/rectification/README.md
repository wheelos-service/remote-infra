# Front and rear camera correction

Apollo corrects the image before H.264 encoding. The browser displays the
encoded pixels directly. Front and rear use separate sampling maps. Switching
gear only changes which center video is visible. Neither the camera index nor
the capture timestamp changes.

## Install on the vehicle side

The server bundle leaves Apollo and the protected vehicle configuration alone.
Use a source checkout at the matching revision with SDK-Kit
`1fb0de2b208558651f8869e5410af632b06104cd` in `data/sdk-kit`.

| Platform | Apollo base revision | Patch after `common.patch` | Bazel config |
| --- | --- | --- | --- |
| x86 with CUDA and NVENC | `apollo-base` / `v1` at `0ac60d95976934e320424eaee1fd9e21232d1450` | `x86.patch` | `hongqi_teleop` |
| Jetson AGX Orin with JetPack, CUDA and the Jetson Multimedia API | `apollo-zhongji` / `teleop-V1` at `8f1e3457b2ced86dbd18af841b9fb5122084cff7` | `jetson.patch` | `jetson_teleop` |

Jetson commit `9d48145e50` already includes both patches. Skip the apply step
on that revision. The x86 patch extends the existing front correction from
`0a7336827f`. Its legacy single-object setting still follows `/dev/video1`.

From the Apollo checkout, set `patches` to this directory in remote-infra.
Choose the platform and matching config from the table.

```sh
patches=/path/to/remote-infra/infra/apollo/rectification
platform=jetson
config=jetson_teleop
git apply --check --whitespace=error "$patches/common.patch" "$patches/$platform.patch"
git apply --whitespace=error "$patches/common.patch" "$patches/$platform.patch"
```

Build in the matching Apollo development environment. The x86 LiveKit
worker in this SDK revision needs glibc 2.35 or compatible. We tested it on
Ubuntu 22.04, separately from the Ubuntu 20.04 x86 camera build.

```sh
bazel build --config="$config" -c opt --lockfile_mode=off //modules/teleop:libteleop_component.so
bazel build --config=dev -c opt --lockfile_mode=off //modules/teleop:vehicle_media_worker
bazel run --config=dev -c opt --lockfile_mode=off //modules/teleop:vehicle_media_worker -- --sdk-smoke
```

Follow the [onboard installation and rollback procedure](../../../docs/vehicle-control-test.md#2-configure-and-start-the-onboard-receiver)
at a maintenance stop. Preserve the existing binary pair, runtime library
paths and protected camera file before switching versions. Verify that the
running Teleop DAG loads the new component and that telemetry resumes.

## Configure only the calibrated views

For four streams, set `camera_layout` to `four` and `camera_source` to
`h264_annexb` in the runtime file. Order the captures as left, center, right,
rear-center. On x86 use `"backend": "x86"` and `devices` with shared capture
and output dimensions. On Jetson keep the ordered `cameras` entries and
their individual sizes and bitrates. The following **synthetic example**
shows the top-level setting to add to the protected `camera_capture_config`
file. Its values illustrate the format only. Use measured lens parameters
and a verified output field of view for the installed cameras.

```json
{
  "rectification": [
    {
      "track": "camera-center",
      "device": "/dev/video1",
      "calibration": "/etc/teleop/calibration/front.yaml",
      "first_row": 0,
      "output_intrinsics": [960, 0, 960, 0, 960, 540, 0, 0, 1]
    },
    {
      "track": "camera-rear-center",
      "device": "/dev/video3",
      "calibration": "/etc/teleop/calibration/rear.yaml",
      "first_row": 0,
      "output_intrinsics": [800, 0, 960, 0, 800, 540, 0, 0, 1]
    }
  ]
}
```

- Each entry must match both the device and the track. Either center can be
  enabled alone. Single-camera `camera0` is also supported. Omit the entire
  key to keep uncorrected capture. Empty lists and duplicate devices fail.
- Each local YAML file supplies the sensor `width`, active `height`, flat
  row-major `K` (nine numbers), `distortion_model` and `D`. Use five
  coefficients for `plumb_bob` and four for `equidistant` or `fisheye`.
  `first_row` defaults to zero. For a 1084-row BASA capture with two
  metadata rows on each edge, set it to 2 and use a 1080-row calibration.
- `output_intrinsics` describes the virtual pinhole camera at the **encoded**
  width and height. A matching `corridor.cameras` entry must use `pinhole`,
  zero distortion and the same matrix. Use three front entries for four
  video feeds. A legacy fourth entry is checked and excluded from publication
  to preserve all three front overlay slots.
- The maps load before capture starts. Invalid files, geometry, or an empty
  field of view stop startup. Unmapped pixels are black. A Jetson runtime
  without the enabled CUDA path rejects configured correction. A surface
  failure drops that frame and retries the branch.

After restarting, use a stationary target to verify straight lines, orientation,
coverage near the vehicle and alignment of each front projection. Check the
reverse view separately. A test-only corridor profile cannot establish lens
calibration. To disable a view, remove its entry, restore any associated
raw-image corridor calibration and restart Teleop.

## Verify with synthetic frames

From Apollo, run the common tests and the GPU target for the platform.
The Jetson tests check padded NV12 planes, fractional fisheye sampling, black
borders, timestamp propagation through NVENC and rejection of invalid geometry.

```sh
bazel test --config="$config" --lockfile_mode=off --test_output=errors \
  //modules/teleop/rectification:rectification_test //modules/teleop:camera_profile_test \
  //modules/teleop:camera_gst_test //modules/teleop:corridor_runtime_test \
  //modules/teleop:corridor_transport_integration_test //modules/teleop:media_test \
  //modules/teleop:telemetry_test @sdk_kit//tests:encoded_video_test

# Jetson
bazel test --config=jetson_teleop //modules/teleop/rectification/jetson:jetson_test

# x86
bazel test --config=hongqi_teleop //modules/teleop:desktop_camera_test
```

On x86, use Python with NumPy, OpenCV and FFmpeg for a four-stream pixel
comparison. This uses a generated YUYV input file. The test opens no camera
devices. If the encoder runs in a container with a different mount path, pass
`--runtime-dir` to `prepare` with the absolute path visible to the encoder.

```sh
fixture=$(mktemp -d)
python3 "$patches/verify_x86.py" prepare "$fixture"
bazel-bin/modules/teleop/desktop_camera_test \
  "$fixture/cameras.json" "$fixture/input.yuyv" "$fixture/out-"
python3 "$patches/verify_x86.py" check "$fixture"
```
