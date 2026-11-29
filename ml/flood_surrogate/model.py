import torch
import torch.nn as nn
import torch.nn.functional as F


class ConvBNReLU(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, dilation: int = 1):
        super().__init__()
        self.block = nn.Sequential(
            nn.Conv2d(in_ch, out_ch, kernel_size=3, padding=dilation, dilation=dilation, bias=False),
            nn.BatchNorm2d(out_ch),
            nn.ReLU(inplace=True),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.block(x)


class ResConvBlock(nn.Module):
    """Quantization-friendly residual block using Conv2d + BatchNorm2d + ReLU."""

    def __init__(self, in_ch: int, out_ch: int, dilation: int = 1):
        super().__init__()
        self.conv1 = ConvBNReLU(in_ch, out_ch, dilation=1)
        self.conv2 = nn.Sequential(
            nn.Conv2d(out_ch, out_ch, kernel_size=3, padding=dilation, dilation=dilation, bias=False),
            nn.BatchNorm2d(out_ch),
        )
        self.shortcut = (
            nn.Identity()
            if in_ch == out_ch
            else nn.Sequential(
                nn.Conv2d(in_ch, out_ch, kernel_size=1, bias=False),
                nn.BatchNorm2d(out_ch),
            )
        )
        self.relu = nn.ReLU(inplace=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out = self.conv1(x)
        out = self.conv2(out) + self.shortcut(x)
        return self.relu(out)


class FloodResUNet(nn.Module):
    """
    Lightweight multi-scale ResUNet (~1.16M params at base_ch=32) for 128x128 SWE surrogate.
    Inputs:  [B, 8, 128, 128]
    Outputs: [B, 2, 128, 128] -> (peak_depth_m, peak_flux_m2s), zeroed inside obstacle cells.
    """

    def __init__(self, in_channels: int = 8, out_channels: int = 2, base_ch: int = 32):
        super().__init__()
        c1, c2, c3, c4 = base_ch, base_ch * 2, base_ch * 3, base_ch * 4

        self.enc1 = ResConvBlock(in_channels, c1)
        self.down1 = nn.MaxPool2d(2)  # 64x64
        self.enc2 = ResConvBlock(c1, c2)
        self.down2 = nn.MaxPool2d(2)  # 32x32
        self.enc3 = ResConvBlock(c2, c3)
        self.down3 = nn.MaxPool2d(2)  # 16x16
        self.enc4 = ResConvBlock(c3, c4)
        self.down4 = nn.MaxPool2d(2)  # 8x8

        # Dilated bottleneck spans full 128m domain at 8x8 resolution
        self.bot1 = ResConvBlock(c4, c4, dilation=1)
        self.bot2 = ResConvBlock(c4, c4, dilation=2)
        self.bot3 = ResConvBlock(c4, c4, dilation=4)

        self.dec4 = ResConvBlock(c4 + c4, c4)
        self.dec3 = ResConvBlock(c4 + c3, c3)
        self.dec2 = ResConvBlock(c3 + c2, c2)
        self.dec1 = ResConvBlock(c2 + c1, c1)

        self.head = nn.Sequential(
            ConvBNReLU(c1, c1),
            nn.Conv2d(c1, out_channels, kernel_size=1, bias=True),
            nn.ReLU(inplace=True),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        e1 = self.enc1(x)
        e2 = self.enc2(self.down1(e1))
        e3 = self.enc3(self.down2(e2))
        e4 = self.enc4(self.down3(e3))

        b = self.bot1(self.down4(e4))
        b = self.bot2(b)
        b = self.bot3(b)

        u4 = F.interpolate(b, scale_factor=2.0, mode="bilinear", align_corners=False)
        d4 = self.dec4(torch.cat([u4, e4], dim=1))

        u3 = F.interpolate(d4, scale_factor=2.0, mode="bilinear", align_corners=False)
        d3 = self.dec3(torch.cat([u3, e3], dim=1))

        u2 = F.interpolate(d3, scale_factor=2.0, mode="bilinear", align_corners=False)
        d2 = self.dec2(torch.cat([u2, e2], dim=1))

        u1 = F.interpolate(d2, scale_factor=2.0, mode="bilinear", align_corners=False)
        d1 = self.dec1(torch.cat([u1, e1], dim=1))

        raw = self.head(d1)
        open_mask = 1.0 - x[:, 3:4, :, :]
        return raw * open_mask


if __name__ == "__main__":
    model = FloodResUNet()
    params = sum(p.numel() for p in model.parameters())
    print(f"FloodResUNet params: {params:,}")
